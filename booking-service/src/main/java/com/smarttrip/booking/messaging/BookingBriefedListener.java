package com.smarttrip.booking.messaging;

import com.rabbitmq.client.Channel;
import com.smarttrip.booking.event.BookingBriefedEvent;
import com.smarttrip.booking.exception.ResourceNotFoundException;
import com.smarttrip.booking.observability.RequestId;
import com.smarttrip.booking.observability.Spans;
import com.smarttrip.booking.service.BookingBriefingService;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.tracing.Tracer;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validator;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Consumes booking.briefed (queue smarttrip.booking.briefed) with manual acks:
 * <ul>
 *   <li>stored or duplicate: ack</li>
 *   <li>malformed JSON, invalid payload, unknown booking: reject(requeue=false), dead-lettered to smarttrip.dlq</li>
 *   <li>transient DB failure: 3 in-process attempts with exponential backoff, then reject(requeue=false)</li>
 * </ul>
 * Never requeue=true: a poison message would loop forever.
 * <p>
 * Each message is handled inside its x-request-id (MDC), and its outcome is counted in
 * smarttrip_events_consumed_total{event="booking.briefed", outcome=processed|duplicate|malformed|failed}.
 * <p>
 * Tracing: the listener container's observation (spring.rabbitmq.listener.simple.observation-enabled) opens a
 * CONSUMER span that continues the traceparent ai-service sent, so the stored briefing closes the trace started
 * by POST /api/core/bookings. This class tags that span with the ids and the outcome (malformed / failed: ERROR).
 */
@Component
public class BookingBriefedListener {

    private static final Logger log = LoggerFactory.getLogger(BookingBriefedListener.class);
    static final int MAX_ATTEMPTS = 3;
    static final String EVENT = "booking.briefed";

    private final BookingBriefingService briefingService;
    private final JsonMapper jsonMapper;
    private final Validator validator;
    private final long baseBackoffMs;
    private final MeterRegistry meterRegistry;
    private final Tracer tracer;

    @Autowired
    public BookingBriefedListener(BookingBriefingService briefingService, JsonMapper jsonMapper, Validator validator,
                                  MeterRegistry meterRegistry, ObjectProvider<Tracer> tracer) {
        this(briefingService, jsonMapper, validator, meterRegistry, tracer.getIfAvailable(() -> Tracer.NOOP), 200);
    }

    BookingBriefedListener(BookingBriefingService briefingService, JsonMapper jsonMapper, Validator validator,
                           MeterRegistry meterRegistry, Tracer tracer, long baseBackoffMs) {
        this.briefingService = briefingService;
        this.jsonMapper = jsonMapper;
        this.validator = validator;
        this.meterRegistry = meterRegistry;
        this.tracer = tracer;
        this.baseBackoffMs = baseBackoffMs;
    }

    @RabbitListener(queues = "${smarttrip.messaging.booking-briefed-queue}", ackMode = "MANUAL")
    public void onMessage(Message message, Channel channel) throws IOException {
        String requestId = RequestId.sanitize(message.getMessageProperties().getHeaders().get(RequestId.AMQP_HEADER));
        Spans.tagCurrent(tracer, Spans.REQUEST_ID, requestId);
        try (RequestId.Scope ignored = RequestId.scope(requestId)) {
            handle(message, channel, requestId);
        }
    }

    private void handle(Message message, Channel channel, String requestId) throws IOException {
        long tag = message.getMessageProperties().getDeliveryTag();
        String messageId = message.getMessageProperties().getMessageId();

        BookingBriefedEvent event;
        try {
            event = jsonMapper.readValue(message.getBody(), BookingBriefedEvent.class);
        } catch (JacksonException ex) { // Jackson 3: unchecked, covers both bad syntax and type mismatches
            log.error("Malformed booking.briefed messageId={} requestId={}: {}; dead-lettering", messageId, requestId, ex.getMessage());
            channel.basicReject(tag, false);
            count("malformed");
            Spans.markCurrentError(tracer, "MalformedJson");
            return;
        }

        Set<ConstraintViolation<BookingBriefedEvent>> violations = validator.validate(event);
        if (!violations.isEmpty()) {
            String details = violations.stream()
                    .map(v -> v.getPropertyPath() + " " + v.getMessage())
                    .sorted()
                    .collect(Collectors.joining(", "));
            log.error("Invalid booking.briefed messageId={} requestId={}: {}; dead-lettering", messageId, requestId, details);
            channel.basicReject(tag, false);
            count("malformed");
            Spans.markCurrentError(tracer, "InvalidEvent");
            return;
        }

        Spans.tagCurrent(tracer, Spans.EVENT_ID, event.eventId().toString());
        Spans.tagCurrent(tracer, Spans.BOOKING_REF, event.bookingRef().toString());

        try {
            BookingBriefingService.Outcome outcome = applyWithRetry(event);
            channel.basicAck(tag, false);
            count(outcome == BookingBriefingService.Outcome.UPDATED ? "processed" : "duplicate");
            log.info("Consumed booking.briefed eventId={} bookingRef={} sourceEventId={} requestId={}: {}",
                    event.eventId(), event.bookingRef(), event.sourceEventId(), requestId, outcome);
        } catch (ResourceNotFoundException ex) {
            log.error("booking.briefed eventId={} bookingRef={}: booking not found; dead-lettering",
                    event.eventId(), event.bookingRef());
            channel.basicReject(tag, false);
            count("failed");
            Spans.markCurrentError(tracer, "BookingNotFound");
        } catch (RuntimeException ex) {
            log.error("booking.briefed eventId={} bookingRef={}: processing failed after {} attempts; dead-lettering",
                    event.eventId(), event.bookingRef(), MAX_ATTEMPTS, ex);
            channel.basicReject(tag, false);
            count("failed");
            Spans.markCurrentError(tracer, ex.getClass().getSimpleName());
        }
    }

    /** Same metric and outcomes as ai-service's consumer, so one Grafana query covers both. */
    private void count(String outcome) {
        Spans.tagCurrent(tracer, Spans.OUTCOME, outcome);
        Counter.builder("smarttrip.events.consumed")
                .description("Integration events consumed (malformed and failed ones are dead-lettered)")
                .tag("event", EVENT)
                .tag("outcome", outcome)
                .register(meterRegistry)
                .increment();
    }

    private BookingBriefingService.Outcome applyWithRetry(BookingBriefedEvent event) {
        for (int attempt = 1; ; attempt++) {
            try {
                return briefingService.applyBriefing(event);
            } catch (DataAccessException ex) {
                if (attempt >= MAX_ATTEMPTS) throw ex;
                long delay = baseBackoffMs * (1L << (attempt - 1));
                log.warn("booking.briefed eventId={} bookingRef={}: attempt {} failed ({}); retrying in {}ms",
                        event.eventId(), event.bookingRef(), attempt, ex.getMessage(), delay);
                sleep(delay);
            }
        }
    }

    private static void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while backing off", ie);
        }
    }
}
