package com.smarttrip.booking.config;

import com.smarttrip.booking.observability.OutboxTracing;
import com.smarttrip.booking.entity.OutboxEvent;
import com.smarttrip.booking.event.BookingConfirmedEvent;
import com.smarttrip.booking.messaging.BookingEventPublisher;
import com.smarttrip.booking.messaging.OutboxRelay;
import com.smarttrip.booking.messaging.OutboxWriter;
import com.smarttrip.booking.repository.OutboxEventRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.skyscreamer.jsonassert.JSONAssert;
import org.skyscreamer.jsonassert.JSONCompareMode;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.json.JsonTest;
import tools.jackson.databind.json.JsonMapper;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Wire contract of booking.confirmed, as ai-service's zod schema (bookingConfirmedEventSchema) reads it.
 * Runs the production publish path without a broker or database: BookingEventPublisher -> OutboxWriter
 * (Spring Boot's auto-configured JSON mapper serialises the payload into the outbox row), then
 * OutboxRelay.toMessage (the exact AMQP message the relay sends). A framework or Jackson upgrade that
 * changes field names, number or date formats, or headers fails here. The JSONB round trip through
 * Postgres is covered by BookingFlowIT.
 */
@JsonTest
class BookingConfirmedEventContractTest {

    private static final MessagingProperties PROPS = new MessagingProperties("smarttrip.events",
            "smarttrip.booking.confirmed", "booking.confirmed", "smarttrip.dlx", "smarttrip.dlq",
            "booking.confirmed.dead", "smarttrip.booking.briefed", "booking.briefed", "booking.briefed.dead", 10);

    private static final OutboxProperties OUTBOX = new OutboxProperties(50, Duration.ofSeconds(1),
            Duration.ofSeconds(5), Duration.ofSeconds(1), Duration.ofMinutes(5), Duration.ofDays(7), Duration.ofHours(1));

    private static final BookingConfirmedEvent EVENT = new BookingConfirmedEvent(
            UUID.fromString("11111111-1111-4111-8111-111111111111"),
            UUID.fromString("22c9afac-0109-4dd1-8f06-a30a931e8478"),
            "Les Orangers Garden Hotel",
            "Hammamet",
            3,
            3,
            true,
            new BigDecimal("480.00"),
            "Ahmed Ben Ali",
            LocalDateTime.of(2026, 12, 16, 10, 15, 30, 123_456_000));

    @Autowired private JsonMapper jsonMapper;

    @Test
    void publishedBookingConfirmedEventMatchesTheConsumerContract() throws Exception {
        Message message = publish(EVENT);
        String json = new String(message.getBody(), StandardCharsets.UTF_8);

        JSONAssert.assertEquals("""
                {"eventId":"11111111-1111-4111-8111-111111111111",
                 "bookingRef":"22c9afac-0109-4dd1-8f06-a30a931e8478",
                 "hotelName":"Les Orangers Garden Hotel",
                 "city":"Hammamet",
                 "nights":3,
                 "stars":3,
                 "freeCancellation":true,
                 "totalCost":480.00,
                 "travellerName":"Ahmed Ben Ali",
                 "confirmedAt":"2026-12-16T10:15:30.123456"}""", json, JSONCompareMode.STRICT);
        // Exact literals zod sees: a JSON number with its scale, and an ISO-8601 local date-time string.
        assertThat(json).contains("\"totalCost\":480.00").contains("\"confirmedAt\":\"2026-12-16T10:15:30.123456\"");

        MessageProperties props = message.getMessageProperties();
        assertThat(props.getContentType()).isEqualTo(MessageProperties.CONTENT_TYPE_JSON);
        assertThat(props.getMessageId()).isEqualTo("11111111-1111-4111-8111-111111111111");
        assertThat(props.getDeliveryMode()).isEqualTo(MessageDeliveryMode.PERSISTENT);
        assertThat(props.getHeaders())
                .doesNotContainKey("__TypeId__")
                .containsEntry("eventType", "BookingConfirmed");
    }

    @Test
    void wholeSecondTimestampAndNullOptionalFieldsKeepTheirShape() throws Exception {
        BookingConfirmedEvent sparse = new BookingConfirmedEvent(EVENT.eventId(), EVENT.bookingRef(),
                null, null, 1, null, null, new BigDecimal("140.00"), null, LocalDateTime.of(2026, 12, 16, 10, 15, 0));

        String json = new String(publish(sparse).getBody(), StandardCharsets.UTF_8);

        JSONAssert.assertEquals("""
                {"eventId":"11111111-1111-4111-8111-111111111111",
                 "bookingRef":"22c9afac-0109-4dd1-8f06-a30a931e8478",
                 "hotelName":null, "city":null, "nights":1, "stars":null, "freeCancellation":null,
                 "totalCost":140.00, "travellerName":null,
                 "confirmedAt":"2026-12-16T10:15:00"}""", json, JSONCompareMode.STRICT);
    }

    /** What the relay would put on the wire for this event: outbox row written in the transaction, then toMessage. */
    private Message publish(BookingConfirmedEvent event) {
        OutboxEventRepository repository = mock(OutboxEventRepository.class);
        when(repository.save(any(OutboxEvent.class))).thenAnswer(inv -> inv.getArgument(0));
        new BookingEventPublisher(new OutboxWriter(repository, jsonMapper, OutboxTracing.noop()), PROPS).bookingConfirmed(event);

        ArgumentCaptor<OutboxEvent> row = ArgumentCaptor.forClass(OutboxEvent.class);
        verify(repository).save(row.capture());
        assertThat(row.getValue().getEventId()).isEqualTo(event.eventId());
        assertThat(row.getValue().getEventType()).isEqualTo("BookingConfirmed");
        assertThat(row.getValue().getRoutingKey()).isEqualTo("booking.confirmed");
        assertThat(row.getValue().getAggregateRef()).isEqualTo(event.bookingRef().toString());

        return new OutboxRelay(repository, mock(RabbitTemplate.class), PROPS, OUTBOX, jsonMapper, new SimpleMeterRegistry(), OutboxTracing.noop()).toMessage(row.getValue());
    }
}
