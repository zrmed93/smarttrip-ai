package com.smarttrip.booking.messaging;

import com.smarttrip.booking.entity.OutboxEvent;
import com.smarttrip.booking.repository.OutboxEventRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import tools.jackson.databind.json.JsonMapper;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Records an integration event in outbox_events inside the CURRENT transaction (MANDATORY: calling it
 * without one is a bug). If the business transaction rolls back, the event row goes with it; if it
 * commits, OutboxRelay delivers the event even if RabbitMQ is down right now.
 */
@Component
public class OutboxWriter {

    static final String REQUEST_ID_HEADER = "x-request-id";

    private static final Logger log = LoggerFactory.getLogger(OutboxWriter.class);

    private final OutboxEventRepository repository;
    private final JsonMapper jsonMapper;

    public OutboxWriter(OutboxEventRepository repository, JsonMapper jsonMapper) {
        this.repository = repository;
        this.jsonMapper = jsonMapper;
    }

    /**
     * @param payload serialised now with Spring Boot's JsonMapper (ISO-8601 dates, BigDecimal scale kept):
     *                the relay sends these bytes unchanged, so the contract is fixed at write time.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public OutboxEvent append(UUID eventId, String eventType, String routingKey, String aggregateRef, Object payload) {
        Map<String, String> headers = new LinkedHashMap<>();
        String requestId = currentRequestId();
        if (requestId != null) {
            headers.put(REQUEST_ID_HEADER, requestId);
        }
        OutboxEvent row = repository.save(OutboxEvent.pending(eventId, eventType, routingKey, aggregateRef,
                jsonMapper.writeValueAsString(payload), jsonMapper.writeValueAsString(headers), Instant.now()));
        log.info("Outbox: recorded {} eventId={} bookingRef={} requestId={}", routingKey, eventId, aggregateRef, requestId);
        return row;
    }

    /**
     * X-Request-Id set by the gateway. The writer runs on the HTTP request thread, so the request is
     * available here; it is stored with the event because the relay later runs on a scheduler thread.
     */
    private static String currentRequestId() {
        if (RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attrs) {
            String id = attrs.getRequest().getHeader("X-Request-Id");
            return id == null || id.isBlank() ? null : id;
        }
        return null;
    }
}
