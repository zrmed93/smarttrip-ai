package com.smarttrip.booking;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.rabbitmq.client.GetResponse;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.core.AmqpAdmin;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.containers.RabbitMQContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;
import org.testcontainers.utility.MountableFile;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * End-to-end: real HTTP -> Spring -> real Postgres (pgvector, seeded by /db/init.sql) -> real RabbitMQ.
 * Needs Docker running. Run with: mvnw verify   (or the VS Code Testing panel).
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class BookingFlowIT {

    private static final String QUEUE = "smarttrip.booking.confirmed";
    private static final String DLQ = "smarttrip.dlq";
    private static final String BRIEFED_QUEUE = "smarttrip.booking.briefed";
    private static final String EXCHANGE = "smarttrip.events";

    @Container
    @ServiceConnection
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(
            DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"))
            // Same schema + seed data as docker-compose: the real init.sql, not a test copy.
            .withCopyFileToContainer(MountableFile.forHostPath(initSql()), "/docker-entrypoint-initdb.d/01-init.sql");

    @Container
    @ServiceConnection
    static final RabbitMQContainer RABBIT = new RabbitMQContainer(DockerImageName.parse("rabbitmq:3-management-alpine"));

    @Autowired private TestRestTemplate http;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RabbitTemplate rabbit;
    @Autowired private AmqpAdmin amqpAdmin;
    @Autowired private ObjectMapper objectMapper;

    @BeforeEach
    void resetState() {
        jdbc.update("TRUNCATE bookings RESTART IDENTITY");
        jdbc.update("UPDATE user_wallets SET balance = 1500.00 WHERE user_id = 1");
        amqpAdmin.purgeQueue(QUEUE, false); // also triggers topology declaration on first use
        amqpAdmin.purgeQueue(DLQ, false);
        amqpAdmin.purgeQueue(BRIEFED_QUEUE, false);
    }

    @Test
    void bookingDebitsWalletPersistsBookingAndPublishesEvent() throws Exception {
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Request-Id", "req-it-42");
        ResponseEntity<JsonNode> response = http.postForEntity("/api/core/bookings",
                new HttpEntity<>(Map.of("userId", 1, "hotelId", 4, "nights", 3), headers), JsonNode.class);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        String bookingRef = response.getBody().at("/booking/bookingRef").asText();
        assertThat(response.getBody().at("/booking/totalCost").decimalValue()).isEqualByComparingTo("480.00");
        assertThat(response.getBody().at("/remainingBalance").decimalValue()).isEqualByComparingTo("1020.00");

        // Wallet debited in Postgres
        assertThat(walletBalance()).isEqualByComparingTo("1020.00");

        // Booking visible through the API
        JsonNode bookings = http.getForObject("/api/core/bookings/1", JsonNode.class);
        assertThat(bookings).hasSize(1);
        assertThat(bookings.get(0).get("bookingRef").asText()).isEqualTo(bookingRef);
        assertThat(bookings.get(0).get("aiBriefingReady").asBoolean()).isFalse();

        // Exactly one BookingConfirmedEvent on the queue, plain JSON for the Node.js consumer
        Message message = rabbit.receive(QUEUE, 5_000);
        assertThat(message).as("booking.confirmed message").isNotNull();
        JsonNode event = objectMapper.readTree(new String(message.getBody(), StandardCharsets.UTF_8));
        assertThat(event.get("bookingRef").asText()).isEqualTo(bookingRef);
        assertThat(event.get("hotelName").asText()).isEqualTo("Les Orangers Garden Hotel");
        assertThat(event.get("city").asText()).isEqualTo("Hammamet");
        assertThat(event.get("nights").asInt()).isEqualTo(3);
        // Additive fields: everything ai-service needs, so it never reads booking_db
        assertThat(event.get("stars").asInt()).isEqualTo(3);
        assertThat(event.get("freeCancellation").asBoolean()).isTrue();
        assertThat(event.get("totalCost").decimalValue()).isEqualByComparingTo("480.00");
        assertThat(event.get("travellerName").asText()).isEqualTo("Ahmed Ben Ali");
        assertThat(event.get("confirmedAt").asText()).isNotBlank();
        assertThat(event.get("eventId").asText()).isNotBlank();

        assertThat(message.getMessageProperties().getMessageId()).isEqualTo(event.get("eventId").asText());
        assertThat(message.getMessageProperties().getContentType()).isEqualTo("application/json");
        assertThat(message.getMessageProperties().getHeaders()).doesNotContainKey("__TypeId__");
        assertThat(message.getMessageProperties().getHeaders()).containsEntry("x-request-id", "req-it-42");
        assertThat(message.getMessageProperties().getHeaders()).containsEntry("eventType", "BookingConfirmed");

        assertThat(rabbit.receive(QUEUE, 500)).as("no duplicate event").isNull();
    }

    @Test
    void insufficientFundsRollsBackAndPublishesNothing() {
        // Djerba Lagoon Resort: 420 x 10 = 4200 > 1500
        ResponseEntity<JsonNode> response = http.postForEntity("/api/core/bookings",
                Map.of("userId", 1, "hotelId", 7, "nights", 10), JsonNode.class);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_ENTITY);
        assertThat(response.getBody().get("required").decimalValue()).isEqualByComparingTo("4200.00");

        assertThat(walletBalance()).isEqualByComparingTo("1500.00");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM bookings", Integer.class)).isZero();
        assertThat(rabbit.receive(QUEUE, 1_000)).as("no event for a rolled-back booking").isNull();
    }

    @Test
    void hotelSearchFiltersSeededHotelsByCityAndPrice() {
        JsonNode hotels = http.getForObject("/api/core/hotels?city=hammamet&maxPrice=200", JsonNode.class);

        assertThat(hotels).hasSize(1);
        assertThat(hotels.get(0).get("name").asText()).isEqualTo("Les Orangers Garden Hotel");

        assertThat(http.getForObject("/api/core/hotels", JsonNode.class)).hasSize(8);
    }

    @Test
    void rejectedEventIsDeadLetteredToDlq() {
        http.postForEntity("/api/core/bookings", Map.of("userId", 1, "hotelId", 2, "nights", 1), JsonNode.class);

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
        String bookingRef = http.postForEntity("/api/core/bookings",
                        Map.of("userId", 1, "hotelId", 1, "nights", 1), JsonNode.class)
                .getBody().at("/booking/bookingRef").asText();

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

        JsonNode bookings = http.getForObject("/api/core/bookings/1", JsonNode.class);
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

    private int queueDepth(String queue) {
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
