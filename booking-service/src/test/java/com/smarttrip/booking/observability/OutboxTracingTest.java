package com.smarttrip.booking.observability;

import com.smarttrip.booking.config.MessagingProperties;
import com.smarttrip.booking.config.OutboxProperties;
import com.smarttrip.booking.entity.OutboxEvent;
import com.smarttrip.booking.messaging.OutboxRelay;
import com.smarttrip.booking.messaging.OutboxWriter;
import com.smarttrip.booking.repository.OutboxEventRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import io.micrometer.tracing.Span;
import io.micrometer.tracing.Tracer;
import io.opentelemetry.api.trace.SpanKind;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.sdk.trace.data.SpanData;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import tools.jackson.databind.json.JsonMapper;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

import static com.smarttrip.booking.observability.TestTracing.UPSTREAM_SPAN_ID;
import static com.smarttrip.booking.observability.TestTracing.UPSTREAM_TRACEPARENT;
import static com.smarttrip.booking.observability.TestTracing.UPSTREAM_TRACE_ID;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The trace context crosses the Transactional Outbox: the writer stores the request's traceparent with the
 * row, the relay publishes inside a PRODUCER span of that trace and sends the span's own traceparent.
 */
class OutboxTracingTest {

    /** Sampled; OpenTelemetry Java also sets the W3C level 2 "random trace id" flag (03). */
    private static final String TRACEPARENT = "^00-([0-9a-f]{32})-([0-9a-f]{16})-0[13]$";
    private static final MessagingProperties MESSAGING = new MessagingProperties("smarttrip.events",
            "smarttrip.booking.confirmed", "booking.confirmed", "smarttrip.dlx", "smarttrip.dlq",
            "booking.confirmed.dead", "smarttrip.booking.briefed", "booking.briefed", "booking.briefed.dead", 10);
    private static final OutboxProperties PROPS = new OutboxProperties(10, Duration.ofSeconds(1),
            Duration.ofMillis(200), Duration.ofSeconds(2), Duration.ofSeconds(30), Duration.ofDays(7), Duration.ofHours(1));

    private final JsonMapper jsonMapper = JsonMapper.builder().build();
    private TestTracing tracing;
    private OutboxEventRepository repository;
    private RabbitTemplate rabbit;

    @BeforeEach
    void setUp() {
        tracing = new TestTracing();
        repository = mock(OutboxEventRepository.class);
        when(repository.save(any(OutboxEvent.class))).thenAnswer(inv -> inv.getArgument(0));
        rabbit = mock(RabbitTemplate.class);
    }

    @Test
    void writerStoresTheTraceparentOfTheCurrentRequestNextToTheRequestId() {
        OutboxWriter writer = new OutboxWriter(repository, jsonMapper, tracing.outboxTracing());
        Span request = tracing.tracer.nextSpan().name("http post /api/core/bookings").start();
        OutboxEvent row;
        try (Tracer.SpanInScope ignored = tracing.tracer.withSpan(request);
             RequestId.Scope ignored2 = RequestId.scope("req-1")) {
            row = writer.append(UUID.randomUUID(), "BookingConfirmed", "booking.confirmed", "ref", Map.of("a", 1));
        } finally {
            request.end();
        }

        Map<String, String> headers = headersOf(row);
        assertThat(headers).containsEntry("x-request-id", "req-1");
        assertThat(headers.get("traceparent")).matches(TRACEPARENT)
                .startsWith("00-" + request.context().traceId() + "-" + request.context().spanId() + "-");
    }

    @Test
    void writerStoresNoTraceHeadersOutsideATrace() {
        OutboxWriter writer = new OutboxWriter(repository, jsonMapper, tracing.outboxTracing());
        OutboxEvent row = writer.append(UUID.randomUUID(), "BookingConfirmed", "booking.confirmed", "ref", Map.of("a", 1));
        assertThat(headersOf(row)).doesNotContainKeys("traceparent", "tracestate");
    }

    @Test
    void relayPublishesInsideAProducerSpanOfTheStoredTraceAndSendsItsOwnTraceparent() {
        OutboxEvent row = pendingRow("{\"x-request-id\":\"req-7\",\"traceparent\":\"" + UPSTREAM_TRACEPARENT + "\"}");
        broker(cd -> cd.getFuture().complete(new CorrelationData.Confirm(true, null)));

        assertThat(relay(row).relayBatch()).isEqualTo(1);

        SpanData publish = tracing.named("publish booking.confirmed");
        assertThat(publish.getKind()).isEqualTo(SpanKind.PRODUCER);
        assertThat(publish.getTraceId()).isEqualTo(UPSTREAM_TRACE_ID);
        assertThat(publish.getParentSpanId()).isEqualTo(UPSTREAM_SPAN_ID);
        assertThat(publish.getStatus().getStatusCode()).isEqualTo(StatusCode.UNSET);
        assertThat(publish.getAttributes().asMap().toString())
                .contains("smarttrip.event_id=" + row.getEventId())
                .contains("smarttrip.booking_ref=" + row.getAggregateRef())
                .contains("smarttrip.request_id=req-7")
                .contains("messaging.rabbitmq.destination.routing_key=booking.confirmed")
                .contains("smarttrip.outbox.attempt=1");

        // The message names the PRODUCER span (ai-service's consumer span becomes its child), not the HTTP span.
        Map<String, Object> sent = sentMessage().getMessageProperties().getHeaders();
        assertThat((String) sent.get("traceparent")).matches(TRACEPARENT)
                .startsWith("00-" + UPSTREAM_TRACE_ID + "-" + publish.getSpanId() + "-");
        assertThat(sent).containsEntry("x-request-id", "req-7").containsEntry("eventType", "BookingConfirmed");
    }

    @Test
    void spansCarryIdsOnlyNeverThePayload() {
        OutboxEvent row = pendingRow("{\"traceparent\":\"" + UPSTREAM_TRACEPARENT + "\"}");
        broker(cd -> cd.getFuture().complete(new CorrelationData.Confirm(true, null)));
        relay(row).relayBatch();
        assertThat(TestTracing.allText(tracing.finished())).doesNotContain("Ahmed", "Hammamet", "Les Orangers");
    }

    @Test
    void failedAttemptIsAnErrorSpanWithItsTypeAndTheBrokerTextStaysOutOfTheSpan() {
        OutboxEvent row = pendingRow("{\"traceparent\":\"" + UPSTREAM_TRACEPARENT + "\"}");
        broker(cd -> cd.getFuture().complete(new CorrelationData.Confirm(false, "PRECONDITION_FAILED - internal detail")));

        assertThat(relay(row).relayBatch()).isZero();

        SpanData publish = tracing.named("publish booking.confirmed");
        assertThat(publish.getTraceId()).isEqualTo(UPSTREAM_TRACE_ID);
        assertThat(publish.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(publish.getAttributes().asMap().toString()).contains("error.type=nack");
        assertThat(row.getLastError()).contains("PRECONDITION_FAILED"); // the detail stays in the outbox row
        // Exported as the collector sees it: no broker text anywhere.
        assertThat(TestTracing.allText(List.of(RedactingSpanExporter.redact(publish)))).doesNotContain("PRECONDITION_FAILED");
    }

    @Test
    void eachRetryIsANewSpanInTheSameTrace() {
        OutboxEvent row = pendingRow("{\"traceparent\":\"" + UPSTREAM_TRACEPARENT + "\"}");
        broker(cd -> cd.getFuture().complete(new CorrelationData.Confirm(false, "nack")));
        OutboxRelay relay = relay(row);
        relay.relayBatch();
        broker(cd -> cd.getFuture().complete(new CorrelationData.Confirm(true, null)));
        relay.relayBatch();

        assertThat(tracing.finished()).hasSize(2).allSatisfy(s -> {
            assertThat(s.getTraceId()).isEqualTo(UPSTREAM_TRACE_ID);
            assertThat(s.getParentSpanId()).isEqualTo(UPSTREAM_SPAN_ID);
        });
        assertThat(tracing.finished().get(1).getAttributes().asMap().toString()).contains("smarttrip.outbox.attempt=2");
    }

    @Test
    void rowWrittenOutsideATraceStartsANewOne() {
        OutboxEvent row = pendingRow("{}");
        broker(cd -> cd.getFuture().complete(new CorrelationData.Confirm(true, null)));
        relay(row).relayBatch();

        SpanData publish = tracing.named("publish booking.confirmed");
        assertThat(publish.getParentSpanId()).isEqualTo("0000000000000000");
        assertThat((String) sentMessage().getMessageProperties().getHeaders().get("traceparent"))
                .contains(publish.getTraceId());
    }

    private OutboxRelay relay(OutboxEvent row) {
        when(repository.lockNextBatch(any(), eq(10))).thenReturn(List.of(row));
        return new OutboxRelay(repository, rabbit, MESSAGING, PROPS, jsonMapper, new SimpleMeterRegistry(), tracing.outboxTracing());
    }

    private void broker(Consumer<CorrelationData> confirm) {
        doAnswer(inv -> {
            confirm.accept(inv.getArgument(3));
            return null;
        }).when(rabbit).send(anyString(), anyString(), any(Message.class), any(CorrelationData.class));
    }

    private Message sentMessage() {
        ArgumentCaptor<Message> sent = ArgumentCaptor.forClass(Message.class);
        verify(rabbit, org.mockito.Mockito.atLeastOnce()).send(eq("smarttrip.events"), eq("booking.confirmed"), sent.capture(), any());
        return sent.getValue();
    }

    @SuppressWarnings("unchecked")
    private Map<String, String> headersOf(OutboxEvent row) {
        return jsonMapper.readValue(row.getHeaders(), Map.class);
    }

    private static OutboxEvent pendingRow(String headers) {
        String payload = "{\"travellerName\":\"Ahmed Ben Ali\",\"city\":\"Hammamet\",\"hotelName\":\"Les Orangers\"}";
        return OutboxEvent.pending(UUID.randomUUID(), "BookingConfirmed", "booking.confirmed", UUID.randomUUID().toString(),
                payload, headers, Instant.now());
    }
}
