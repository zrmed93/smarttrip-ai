package com.smarttrip.booking.messaging;

import com.smarttrip.booking.entity.OutboxEvent;
import com.smarttrip.booking.observability.OutboxTracing;
import com.smarttrip.booking.observability.RequestId;
import com.smarttrip.booking.repository.OutboxEventRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Records an integration event in outbox_events inside the CURRENT transaction (MANDATORY: calling it
 * without one is a bug). If the business transaction rolls back, the event row goes with it; if it
 * commits, OutboxRelay delivers the event even if RabbitMQ is down right now.
 * <p>
 * The relay publishes later, on a scheduler thread, so the request's correlation travels with the row
 * (outbox_events.headers): x-request-id and the W3C traceparent of the current span.
 */
@Component
public class OutboxWriter {

    private static final Logger log = LoggerFactory.getLogger(OutboxWriter.class);

    private final OutboxEventRepository repository;
    private final JsonMapper jsonMapper;
    private final OutboxTracing tracing;

    public OutboxWriter(OutboxEventRepository repository, JsonMapper jsonMapper, OutboxTracing tracing) {
        this.repository = repository;
        this.jsonMapper = jsonMapper;
        this.tracing = tracing;
    }

    /**
     * @param payload serialised now with Spring Boot's JsonMapper (ISO-8601 dates, BigDecimal scale kept):
     *                the relay sends these bytes unchanged, so the contract is fixed at write time.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public OutboxEvent append(UUID eventId, String eventType, String routingKey, String aggregateRef, Object payload) {
        Map<String, String> headers = new LinkedHashMap<>();
        // The relay runs later on a scheduler thread: the request id travels with the row.
        String requestId = RequestId.current();
        if (requestId != null) {
            headers.put(RequestId.AMQP_HEADER, requestId);
        }
        headers.putAll(tracing.currentTraceHeaders());
        OutboxEvent row = repository.save(OutboxEvent.pending(eventId, eventType, routingKey, aggregateRef,
                jsonMapper.writeValueAsString(payload), jsonMapper.writeValueAsString(headers), Instant.now()));
        log.info("Outbox: recorded {} eventId={} bookingRef={} requestId={}", routingKey, eventId, aggregateRef, requestId);
        return row;
    }
}
