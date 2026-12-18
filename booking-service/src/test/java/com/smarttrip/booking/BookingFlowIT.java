package com.smarttrip.booking;

import com.rabbitmq.client.GetResponse;
import com.smarttrip.booking.messaging.BookingEventPublisher;
import com.smarttrip.booking.observability.RedactingSpanExporter;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.trace.SpanKind;
import io.opentelemetry.exporter.otlp.http.trace.OtlpHttpSpanExporter;
import io.opentelemetry.sdk.testing.exporter.InMemorySpanExporter;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.export.SpanExporter;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.amqp.core.AmqpAdmin;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.boot.resttestclient.autoconfigure.AutoConfigureRestTestClient;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.client.EntityExchangeResult;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.client.RestTestClient;
import org.testcontainers.containers.Container.ExecResult;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.rabbitmq.RabbitMQContainer;
import org.testcontainers.utility.DockerImageName;
import org.testcontainers.utility.MountableFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;

/**
 * End-to-end: real HTTP -> Spring -> real Postgres (pgvector, seeded by /db/init.sql) -> outbox relay
 * -> real RabbitMQ. Needs Docker running. Run with: mvnw verify   (or the VS Code Testing panel).
 * The relay polls fast here so the asynchronous delivery stays quick to assert.
 * <p>
 * Tracing: spans are exported to an OTLP endpoint where nothing listens (the service must run fine without
 * Tempo) and to an in-memory exporter that the tracing tests read.
 */
@Testcontainers
@ExtendWith(OutputCaptureExtension.class)
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "management.opentelemetry.tracing.export.otlp.endpoint=http://127.0.0.1:9/v1/traces",
        "management.opentelemetry.tracing.export.schedule-delay=100ms",
        "smarttrip.outbox.poll-interval=100ms",
        "smarttrip.outbox.initial-backoff=200ms",
        "smarttrip.outbox.max-backoff=1s",
        // Testcontainers stops Postgres before the cached context closes: a relay run caught in between
        // would otherwise block JVM exit for Hikari's default 30 s connection timeout (value in ms).
        "spring.datasource.hikari.connection-timeout=2000"})
@AutoConfigureRestTestClient
class BookingFlowIT {

    private static final String QUEUE = "smarttrip.booking.confirmed";
    private static final String DLQ = "smarttrip.dlq";
    private static final String BRIEFED_QUEUE = "smarttrip.booking.briefed";
    private static final String EXCHANGE = "smarttrip.events";

    @Container
    @ServiceConnection
    static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer(
            DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"))
            // Same schema + seed data as docker-compose: the real init.sql, not a test copy.
            .withCopyFileToContainer(MountableFile.forHostPath(initSql()), "/docker-entrypoint-initdb.d/01-init.sql");

    @Container
    @ServiceConnection
    static final RabbitMQContainer RABBIT = new RabbitMQContainer(DockerImageName.parse("rabbitmq:3-management-alpine"));

    @Autowired private RestTestClient http;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RabbitTemplate rabbit;
    @Autowired private AmqpAdmin amqpAdmin;
    @Autowired private JsonMapper jsonMapper;
    @MockitoSpyBean private BookingEventPublisher bookingEvents; // real behaviour unless a test stubs it
    private final InMemorySpanExporter spans = SpanCapture.SPANS;
    @Autowired private ApplicationContext context;

    private static final String TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
    private static final String CALLER_SPAN_ID = "00f067aa0ba902b7";
    /** Sampled; OpenTelemetry Java also sets the W3C level 2 "random trace id" flag (03). */
    private static final String TRACEPARENT = "^00-([0-9a-f]{32})-([0-9a-f]{16})-0[13]$";

    /**
     * Collects every exported span, through the same RedactingSpanExporter wrapper as the OTLP exporter (the bean
     * is wrapped, hence the static reference instead of injecting the concrete type).
     */
    @TestConfiguration
    static class SpanCapture {
        static final InMemorySpanExporter SPANS = InMemorySpanExporter.create();

        @Bean
        SpanExporter capturingSpanExporter() {
            return SPANS;
        }
    }

    @BeforeEach
    void resetState() {
        // Outbox first: TRUNCATE waits for an in-flight relay batch, whose messages the purges below then remove.
        jdbc.update("TRUNCATE bookings, outbox_events RESTART IDENTITY");
        jdbc.update("UPDATE user_wallets SET balance = 1500.00 WHERE user_id = 1");
        amqpAdmin.purgeQueue(QUEUE, false); // also triggers topology declaration on first use
        amqpAdmin.purgeQueue(DLQ, false);
        amqpAdmin.purgeQueue(BRIEFED_QUEUE, false);
        spans.reset();
    }

    @Test
    void bookingDebitsWalletPersistsBookingAndPublishesEvent() throws Exception {
        EntityExchangeResult<JsonNode> response = postBooking(Map.of("userId", 1, "hotelId", 4, "nights", 3), "req-it-42");

        assertThat(response.getStatus()).isEqualTo(HttpStatus.CREATED);
        String bookingRef = response.getResponseBody().at("/booking/bookingRef").asString();
        assertThat(response.getResponseBody().at("/booking/totalCost").decimalValue()).isEqualByComparingTo("480.00");
        assertThat(response.getResponseBody().at("/remainingBalance").decimalValue()).isEqualByComparingTo("1020.00");

        // Wallet debited in Postgres
        assertThat(walletBalance()).isEqualByComparingTo("1020.00");

        // Booking visible through the API
        JsonNode bookings = getJson("/api/core/bookings/1");
        assertThat(bookings).hasSize(1);
        assertThat(bookings.get(0).get("bookingRef").asString()).isEqualTo(bookingRef);
        assertThat(bookings.get(0).get("aiBriefingReady").asBoolean()).isFalse();

        // Exactly one BookingConfirmedEvent on the queue, plain JSON for the Node.js consumer
        Message message = rabbit.receive(QUEUE, 5_000);
        assertThat(message).as("booking.confirmed message").isNotNull();
        JsonNode event = jsonMapper.readTree(new String(message.getBody(), StandardCharsets.UTF_8));
        assertThat(event.get("bookingRef").asString()).isEqualTo(bookingRef);
        assertThat(event.get("hotelName").asString()).isEqualTo("Les Orangers Garden Hotel");
        assertThat(event.get("city").asString()).isEqualTo("Hammamet");
        assertThat(event.get("nights").asInt()).isEqualTo(3);
        // Additive fields: everything ai-service needs, so it never reads booking_db
        assertThat(event.get("stars").asInt()).isEqualTo(3);
        assertThat(event.get("freeCancellation").asBoolean()).isTrue();
        assertThat(event.get("totalCost").decimalValue()).isEqualByComparingTo("480.00");
        assertThat(event.get("travellerName").asString()).isEqualTo("Ahmed Ben Ali");
        assertThat(event.get("confirmedAt").asString()).isNotBlank();
        assertThat(event.get("eventId").asString()).isNotBlank();

        assertThat(message.getMessageProperties().getMessageId()).isEqualTo(event.get("eventId").asString());
        assertThat(message.getMessageProperties().getContentType()).isEqualTo("application/json");
        assertThat(message.getMessageProperties().getHeaders()).doesNotContainKey("__TypeId__");
        assertThat(message.getMessageProperties().getHeaders()).containsEntry("x-request-id", "req-it-42");
        assertThat(message.getMessageProperties().getHeaders()).containsEntry("eventType", "BookingConfirmed");
        assertThat(message.getMessageProperties().getReceivedDeliveryMode()).isEqualTo(MessageDeliveryMode.PERSISTENT);

        // The outbox row behind it: same eventId, marked published after the publisher confirm.
        awaitTrue(() -> outboxRow(bookingRef).get("published_at") != null);
        Map<String, Object> row = outboxRow(bookingRef);
        assertThat(row.get("event_id").toString()).isEqualTo(event.get("eventId").asString());
        assertThat(row).containsEntry("event_type", "BookingConfirmed").containsEntry("routing_key", "booking.confirmed")
                .containsEntry("attempts", 0);

        assertThat(rabbit.receive(QUEUE, 500)).as("no duplicate event").isNull();
    }

    @Test
    void bookingWhileRabbitMqIsDownIsDeliveredOnceTheBrokerIsBack() throws Exception {
        stopBroker();
        String bookingRef;
        try {
            // The booking does not depend on the broker: 201, wallet debited, event parked in the outbox.
            EntityExchangeResult<JsonNode> response = postBooking(Map.of("userId", 1, "hotelId", 2, "nights", 2), "req-outage-1");
            assertThat(response.getStatus()).isEqualTo(HttpStatus.CREATED);
            bookingRef = response.getResponseBody().at("/booking/bookingRef").asString();
            assertThat(walletBalance()).isEqualByComparingTo("1210.00");

            // The relay keeps trying and records why it failed; the row stays pending.
            awaitTrue(() -> ((Number) outboxRow(bookingRef).get("attempts")).intValue() >= 2);
            Map<String, Object> pending = outboxRow(bookingRef);
            assertThat(pending.get("published_at")).isNull();
            assertThat((String) pending.get("last_error")).isNotBlank();

            // The backlog is visible in /actuator/health (503 overall here: the rabbit component is DOWN).
            JsonNode outboxHealth = getJsonAnyStatus("/actuator/health").at("/components/outbox");
            assertThat(outboxHealth.at("/status").asString()).isEqualTo("UP");
            assertThat(outboxHealth.at("/details/pending").asLong()).isEqualTo(1);
            assertThat(outboxHealth.at("/details/oldestPendingAgeSeconds").asLong()).isGreaterThanOrEqualTo(0);
        } finally {
            startBroker();
        }

        // Broker back: the same event is delivered, with the contract headers, and the row is marked published.
        Message message = rabbit.receive(QUEUE, 30_000);
        assertThat(message).as("booking.confirmed delivered after the outage").isNotNull();
        JsonNode event = jsonMapper.readTree(new String(message.getBody(), StandardCharsets.UTF_8));
        assertThat(event.get("bookingRef").asString()).isEqualTo(bookingRef);
        assertThat(event.get("totalCost").decimalValue()).isEqualByComparingTo("290.00");

        Map<String, Object> row = outboxRow(bookingRef);
        MessageProperties props = message.getMessageProperties();
        assertThat(props.getMessageId()).isEqualTo(row.get("event_id").toString()).isEqualTo(event.get("eventId").asString());
        assertThat(props.getContentType()).isEqualTo("application/json");
        assertThat(props.getReceivedDeliveryMode()).isEqualTo(MessageDeliveryMode.PERSISTENT);
        assertThat(props.getHeaders())
                .containsEntry("eventType", "BookingConfirmed")
                .containsEntry("x-request-id", "req-outage-1")
                .doesNotContainKey("__TypeId__");

        awaitTrue(() -> outboxRow(bookingRef).get("published_at") != null);
        assertThat(rabbit.receive(QUEUE, 1_000)).as("delivered exactly once after recovery").isNull();
        assertThat(getJson("/actuator/health").at("/components/outbox/details/pending").asLong()).isZero();
    }

    @Test
    void failureAfterTheOutboxInsertRollsBackTheEventWithTheBooking() throws Exception {
        // Fail the booking transaction AFTER its outbox row has been inserted.
        AtomicInteger outboxRowsInsideTransaction = new AtomicInteger(-1);
        doAnswer(inv -> {
            inv.callRealMethod();
            // Same thread, same transaction: JdbcTemplate sees the uncommitted INSERT.
            outboxRowsInsideTransaction.set(jdbc.queryForObject("SELECT count(*) FROM outbox_events", Integer.class));
            throw new IllegalStateException("simulated failure after the outbox insert");
        }).when(bookingEvents).bookingConfirmed(any());

        EntityExchangeResult<JsonNode> response = postBooking(Map.of("userId", 1, "hotelId", 4, "nights", 1), null);

        assertThat(response.getStatus()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
        assertThat(outboxRowsInsideTransaction.get()).as("row was written inside the transaction").isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM outbox_events", Integer.class)).as("rolled back").isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM bookings", Integer.class)).isZero();
        assertThat(walletBalance()).isEqualByComparingTo("1500.00");
        assertThat(rabbit.receive(QUEUE, 1_000)).as("no event for a rolled-back booking").isNull();
    }

    @Test
    void insufficientFundsRollsBackAndPublishesNothing() {
        // Djerba Lagoon Resort: 420 x 10 = 4200 > 1500
        EntityExchangeResult<JsonNode> response = postBooking(Map.of("userId", 1, "hotelId", 7, "nights", 10), null);

        assertThat(response.getStatus()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(response.getResponseBody().get("required").decimalValue()).isEqualByComparingTo("4200.00");

        assertThat(walletBalance()).isEqualByComparingTo("1500.00");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM bookings", Integer.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM outbox_events", Integer.class)).isZero();
        assertThat(rabbit.receive(QUEUE, 1_000)).as("no event for a rolled-back booking").isNull();
    }

    @Test
    void concurrentBookingsOnOneWalletCannotDoubleSpend() throws Exception {
        // 420 x 3 = 1260 each: either fits the 1500.00 balance alone, both together do not.
        // The PESSIMISTIC_WRITE wallet lock (SELECT ... FOR [NO KEY] UPDATE) must serialise them.
        var start = new java.util.concurrent.CountDownLatch(1);
        try (var pool = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var a = pool.submit(() -> { start.await(); return postBooking(Map.of("userId", 1, "hotelId", 7, "nights", 3), null); });
            var b = pool.submit(() -> { start.await(); return postBooking(Map.of("userId", 1, "hotelId", 7, "nights", 3), null); });
            start.countDown();

            assertThat(List.of(a.get().getStatus(), b.get().getStatus()))
                    .containsExactlyInAnyOrder(HttpStatus.CREATED, HttpStatus.UNPROCESSABLE_CONTENT);
        }
        assertThat(walletBalance()).isEqualByComparingTo("240.00");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM bookings", Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM outbox_events", Integer.class)).isEqualTo(1);
    }

    @Test
    void hotelSearchFiltersSeededHotelsByCityAndPrice() {
        JsonNode hotels = getJson("/api/core/hotels?city=hammamet&maxPrice=200");

        assertThat(hotels).hasSize(1);
        assertThat(hotels.get(0).get("name").asString()).isEqualTo("Les Orangers Garden Hotel");

        assertThat(getJson("/api/core/hotels")).hasSize(8);
    }

    @Test
    void rejectedEventIsDeadLetteredToDlq() throws Exception {
        postBooking(Map.of("userId", 1, "hotelId", 2, "nights", 1), null);
        awaitTrue(() -> queueDepth(QUEUE) == 1); // the relay publishes asynchronously

        // Simulate a consumer (ai-service) failing permanently: reject without requeue.
        rabbit.execute(channel -> {
            GetResponse delivery = channel.basicGet(QUEUE, false);
            assertThat(delivery).isNotNull();
            channel.basicReject(delivery.getEnvelope().getDeliveryTag(), false);
            return null;
        });

        Message dead = rabbit.receive(DLQ, 5_000);
        assertThat(dead).as("message routed to smarttrip.dlq").isNotNull();
        assertThat(new String(dead.getBody(), StandardCharsets.UTF_8)).contains("Hotel Carthage Avenue");
    }

    @Test
    void bookingBriefedEventStoresBriefingExactlyOnce() throws Exception {
        String bookingRef = postBooking(Map.of("userId", 1, "hotelId", 1, "nights", 1), null)
                .getResponseBody().at("/booking/bookingRef").asString();

        publishBriefed("""
                {"eventId":"%s","bookingRef":"%s","briefing":"### Packing list\\n- Light jacket"}"""
                .formatted(UUID.randomUUID(), bookingRef));
        awaitTrue(() -> briefingOf(bookingRef) != null);
        assertThat(briefingOf(bookingRef)).isEqualTo("### Packing list\n- Light jacket");

        // Redelivery / duplicate with different text: first briefing wins, message is acked (not dead-lettered).
        publishBriefed("""
                {"eventId":"%s","bookingRef":"%s","briefing":"SECOND"}""".formatted(UUID.randomUUID(), bookingRef));
        awaitTrue(() -> queueDepth(BRIEFED_QUEUE) == 0);
        Thread.sleep(500);
        assertThat(briefingOf(bookingRef)).isEqualTo("### Packing list\n- Light jacket");
        assertThat(rabbit.receive(DLQ, 500)).as("duplicate is not dead-lettered").isNull();

        JsonNode bookings = getJson("/api/core/bookings/1");
        assertThat(bookings.get(0).get("aiBriefingReady").asBoolean()).isTrue();
    }

    @Test
    void invalidBookingBriefedEventIsDeadLettered() {
        publishBriefed("{\"eventId\":\"" + UUID.randomUUID() + "\",\"briefing\":\"no bookingRef\"}");

        Message dead = rabbit.receive(DLQ, 5_000);
        assertThat(dead).as("invalid booking.briefed routed to smarttrip.dlq").isNotNull();
        assertThat(new String(dead.getBody(), StandardCharsets.UTF_8)).contains("no bookingRef");
    }

    @Test
    void bookingBriefedEventForUnknownBookingIsDeadLettered() {
        publishBriefed("""
                {"eventId":"%s","bookingRef":"%s","briefing":"orphan"}""".formatted(UUID.randomUUID(), UUID.randomUUID()));

        Message dead = rabbit.receive(DLQ, 5_000);
        assertThat(dead).as("unknown booking routed to smarttrip.dlq").isNotNull();
        assertThat(new String(dead.getBody(), StandardCharsets.UTF_8)).contains("orphan");
    }

    @Test
    void echoesTheRequestIdAndExposesPrometheusMetrics() {
        EntityExchangeResult<JsonNode> response = postBooking(Map.of("userId", 1, "hotelId", 4, "nights", 1), "req-it-metrics");
        assertThat(response.getStatus()).isEqualTo(HttpStatus.CREATED);
        assertThat(response.getResponseHeaders().getFirst("X-Request-Id")).isEqualTo("req-it-metrics");

        String metrics = http.get().uri("/actuator/prometheus").exchange()
                .expectStatus().isOk()
                .expectBody(String.class).returnResult().getResponseBody();

        // Custom SmartTrip meters, the common application tag and real histogram buckets for p95 panels.
        assertThat(metrics)
                .contains("smarttrip_bookings_confirmed_total{application=\"booking-service\"")
                .contains("smarttrip_outbox_pending{application=\"booking-service\"")
                .contains("smarttrip_outbox_oldest_pending_age_seconds{application=\"booking-service\"")
                .contains("smarttrip_outbox_published_total{application=\"booking-service\"")
                .contains("http_server_requests_seconds_bucket{application=\"booking-service\"");
    }

    @Test
    void oneTraceFromTheHttpRequestThroughTheOutboxToRabbitMq(CapturedOutput output) throws Exception {
        String callerTraceparent = "00-" + TRACE_ID + "-" + CALLER_SPAN_ID + "-01";
        EntityExchangeResult<JsonNode> response = http.post().uri("/api/core/bookings")
                .contentType(MediaType.APPLICATION_JSON)
                .headers(h -> {
                    h.set("X-Request-Id", "req-trace-1");
                    h.set("traceparent", callerTraceparent);
                })
                .body(Map.of("userId", 1, "hotelId", 4, "nights", 1))
                .exchange().expectBody(JsonNode.class).returnResult();
        assertThat(response.getStatus()).isEqualTo(HttpStatus.CREATED);
        String bookingRef = response.getResponseBody().at("/booking/bookingRef").asString();

        // 1. The HTTP server span continues the caller's trace and carries the X-Request-Id.
        SpanData server = awaitSpan(s -> s.getKind() == SpanKind.SERVER && s.getTraceId().equals(TRACE_ID));
        assertThat(server.getParentSpanId()).isEqualTo(CALLER_SPAN_ID);
        assertThat(server.getAttributes().get(AttributeKey.stringKey("smarttrip.request_id"))).isEqualTo("req-trace-1");

        // 2. The outbox row stores the server span's traceparent (the relay runs later, on another thread).
        @SuppressWarnings("unchecked")
        Map<String, String> stored = jsonMapper.readValue(outboxRow(bookingRef).get("headers").toString(), Map.class);
        assertThat(stored.get("traceparent")).startsWith("00-" + TRACE_ID + "-" + server.getSpanId() + "-");

        // 3. The relay publishes inside a PRODUCER span of the same trace and sends ITS traceparent.
        Message message = rabbit.receive(QUEUE, 5_000);
        assertThat(message).isNotNull();
        SpanData publish = awaitSpan(s -> s.getName().equals("publish booking.confirmed") && s.getTraceId().equals(TRACE_ID));
        assertThat(publish.getKind()).isEqualTo(SpanKind.PRODUCER);
        assertThat(publish.getParentSpanId()).isEqualTo(server.getSpanId());
        assertThat(publish.getAttributes().get(AttributeKey.stringKey("smarttrip.booking_ref"))).isEqualTo(bookingRef);
        String sent = (String) message.getMessageProperties().getHeaders().get("traceparent");
        assertThat(sent).matches(TRACEPARENT).startsWith("00-" + TRACE_ID + "-" + publish.getSpanId() + "-");
        assertThat(message.getMessageProperties().getHeaders()).containsEntry("x-request-id", "req-trace-1");

        // 4. Log lines carry the trace id next to the request id.
        assertThat(output.getAll()).contains("[req=req-trace-1 trace=" + TRACE_ID + "]");
    }

    @Test
    void bookingBriefedConsumerSpanContinuesAiServicesTrace() throws Exception {
        String bookingRef = postBooking(Map.of("userId", 1, "hotelId", 1, "nights", 1), null)
                .getResponseBody().at("/booking/bookingRef").asString();
        String aiServiceSpanId = "b7ad6b7169203331";

        MessageProperties props = new MessageProperties();
        props.setContentType(MessageProperties.CONTENT_TYPE_JSON);
        props.setMessageId(UUID.randomUUID().toString());
        props.setHeader("eventType", "BookingBriefed");
        props.setHeader("x-request-id", "req-briefed-9");
        props.setHeader("traceparent", "00-" + TRACE_ID + "-" + aiServiceSpanId + "-01");
        String body = "{\"eventId\":\"" + UUID.randomUUID() + "\",\"bookingRef\":\"" + bookingRef
                + "\",\"briefing\":\"### Packing list\\n- Sunscreen for Ahmed\"}";
        rabbit.send(EXCHANGE, "booking.briefed", new Message(body.getBytes(StandardCharsets.UTF_8), props));
        awaitTrue(() -> briefingOf(bookingRef) != null);

        SpanData consume = awaitSpan(s -> s.getKind() == SpanKind.CONSUMER && s.getTraceId().equals(TRACE_ID));
        assertThat(consume.getParentSpanId()).isEqualTo(aiServiceSpanId);
        assertThat(consume.getAttributes().get(AttributeKey.stringKey("smarttrip.outcome"))).isEqualTo("processed");
        assertThat(consume.getAttributes().get(AttributeKey.stringKey("smarttrip.booking_ref"))).isEqualTo(bookingRef);
        assertThat(consume.getAttributes().get(AttributeKey.stringKey("smarttrip.request_id"))).isEqualTo("req-briefed-9");
        assertThat(consume.getAttributes().toString()).doesNotContain("Sunscreen", "Ahmed");
    }

    @Test
    void exportedSpansNeverContainRequestTextAndActuatorCallsAreNotExported() throws Exception {
        String secret = "my-passport-number-X1234567";
        EntityExchangeResult<String> bad = http.post().uri("/api/core/bookings")
                .contentType(MediaType.APPLICATION_JSON)
                .header("X-Request-Id", "req-leak-1")
                .body("{\"userId\": 1, \"note\": \"" + secret + "\", ")
                .exchange().expectBody(String.class).returnResult();
        assertThat(bad.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST);
        http.get().uri("/actuator/health").exchange();

        SpanData server = awaitSpan(s -> "req-leak-1".equals(s.getAttributes().get(AttributeKey.stringKey("smarttrip.request_id"))));
        assertThat(server.getStatus().getDescription()).isEmpty();
        Thread.sleep(300); // one more export round for the actuator span, had it been exported
        List<SpanData> all = spans.getFinishedSpanItems();
        assertThat(all.toString()).doesNotContain(secret);
        assertThat(all).noneMatch(s -> String.valueOf(s.getAttributes().get(AttributeKey.stringKey("http.url"))).startsWith("/actuator"));
    }

    @Test
    void everySpanExporterIsRedactingAndAnUnreachableCollectorChangesNothing() {
        // The OTLP exporter targets a port where nothing listens; every other test in this class still passes.
        assertThat(context.getBeansOfType(SpanExporter.class).values())
                .allSatisfy(e -> assertThat(e).isInstanceOf(RedactingSpanExporter.class))
                .anySatisfy(e -> assertThat(((RedactingSpanExporter) e).delegate()).isInstanceOf(OtlpHttpSpanExporter.class));
        assertThat(postBooking(Map.of("userId", 1, "hotelId", 4, "nights", 1), null).getStatus()).isEqualTo(HttpStatus.CREATED);
    }

    private SpanData awaitSpan(java.util.function.Predicate<SpanData> match) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 10_000;
        while (System.currentTimeMillis() < deadline) {
            var found = spans.getFinishedSpanItems().stream().filter(match).findFirst();
            if (found.isPresent()) return found.get();
            Thread.sleep(100);
        }
        throw new AssertionError("no matching span within 10s in " + spans.getFinishedSpanItems().stream()
                .map(s -> s.getName() + "/" + s.getKind()).toList());
    }

    private EntityExchangeResult<JsonNode> postBooking(Map<String, Object> body, String requestId) {
        return http.post().uri("/api/core/bookings")
                .contentType(MediaType.APPLICATION_JSON)
                .headers(h -> {
                    if (requestId != null) h.set("X-Request-Id", requestId);
                })
                .body(body)
                .exchange()
                .expectBody(JsonNode.class)
                .returnResult();
    }

    private JsonNode getJson(String uri) {
        return http.get().uri(uri).exchange().expectStatus().isOk().expectBody(JsonNode.class).returnResult().getResponseBody();
    }

    private JsonNode getJsonAnyStatus(String uri) {
        return http.get().uri(uri).exchange().expectBody(JsonNode.class).returnResult().getResponseBody();
    }

    private Map<String, Object> outboxRow(String bookingRef) {
        return jdbc.queryForMap("SELECT * FROM outbox_events WHERE aggregate_ref = ?", bookingRef);
    }

    /** Stops the RabbitMQ application inside the container (the port mapping stays the same for the restart). */
    private static void stopBroker() throws Exception {
        rabbitmqctl("stop_app");
    }

    private static void startBroker() throws Exception {
        rabbitmqctl("start_app");
        rabbitmqctl("await_startup");
    }

    @Test
    void everyQueueIsAReplicatedQuorumQueue() throws Exception {
        ExecResult result = RABBIT.execInContainer(
                "rabbitmqctl", "list_queues", "--quiet", "--no-table-headers", "name", "type");
        assertThat(result.getExitCode()).as(result.getStderr()).isZero();

        assertThat(result.getStdout().lines().map(String::strip))
                .contains(QUEUE + "\tquorum", BRIEFED_QUEUE + "\tquorum", DLQ + "\tquorum");
    }

    private static void rabbitmqctl(String command) throws Exception {
        ExecResult result = RABBIT.execInContainer("rabbitmqctl", command);
        assertThat(result.getExitCode()).as("rabbitmqctl %s: %s", command, result.getStderr()).isZero();
    }

    private void publishBriefed(String json) {
        MessageProperties props = new MessageProperties();
        props.setContentType(MessageProperties.CONTENT_TYPE_JSON);
        props.setMessageId(UUID.randomUUID().toString());
        props.setHeader("eventType", "BookingBriefed");
        rabbit.send(EXCHANGE, "booking.briefed", new Message(json.getBytes(StandardCharsets.UTF_8), props));
    }

    private String briefingOf(String bookingRef) {
        return jdbc.queryForObject("SELECT ai_briefing FROM bookings WHERE booking_ref = ?::uuid", String.class, bookingRef);
    }

    private long queueDepth(String queue) {
        var info = amqpAdmin.getQueueInfo(queue);
        return info == null ? 0 : info.getMessageCount();
    }

    private static void awaitTrue(java.util.function.BooleanSupplier condition) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 10_000;
        while (!condition.getAsBoolean()) {
            if (System.currentTimeMillis() > deadline) throw new AssertionError("condition not met within 10s");
            Thread.sleep(100);
        }
    }

    private java.math.BigDecimal walletBalance() {
        return jdbc.queryForObject("SELECT balance FROM user_wallets WHERE user_id = 1", java.math.BigDecimal.class);
    }

    /** Works whether tests run from /booking-service (Maven) or the repo root (IDE). */
    private static Path initSql() {
        return List.of(Path.of("../db/init.sql"), Path.of("db/init.sql")).stream()
                .filter(Files::exists)
                .findFirst()
                .map(Path::toAbsolutePath)
                .orElseThrow(() -> new IllegalStateException("db/init.sql not found from " + Path.of("").toAbsolutePath()));
    }
}
