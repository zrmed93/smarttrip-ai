package com.smarttrip.booking.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.ColumnTransformer;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * One integration event waiting to be (or already) relayed to RabbitMQ: a row of outbox_events.
 * Inserted by OutboxWriter in the business transaction, updated only by OutboxRelay.
 * <p>
 * payload and headers are JSON text stored as JSONB: the relay sends the payload bytes as they are,
 * so the wire format is fixed when the event is recorded, not when it is relayed.
 */
@Entity
@Table(name = "outbox_events")
public class OutboxEvent {

    private static final int MAX_ERROR_LENGTH = 1000;

    /** IDENTITY: the INSERT runs at save(), inside the caller's transaction. */
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "event_id", nullable = false, unique = true, updatable = false)
    private UUID eventId;

    @Column(name = "event_type", nullable = false, updatable = false)
    private String eventType;

    @Column(name = "routing_key", nullable = false, updatable = false)
    private String routingKey;

    @Column(name = "aggregate_ref", nullable = false, updatable = false)
    private String aggregateRef;

    @Column(nullable = false, updatable = false, columnDefinition = "jsonb")
    @ColumnTransformer(write = "?::jsonb")
    private String payload;

    @Column(nullable = false, updatable = false, columnDefinition = "jsonb")
    @ColumnTransformer(write = "?::jsonb")
    private String headers;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "published_at")
    private Instant publishedAt;

    /** Failed publish attempts so far (nack, unroutable, confirm timeout, broker unreachable). */
    @Column(nullable = false)
    private int attempts;

    @Column(name = "next_attempt_at", nullable = false)
    private Instant nextAttemptAt;

    @Column(name = "last_error")
    private String lastError;

    protected OutboxEvent() {
        // for JPA
    }

    public static OutboxEvent pending(UUID eventId, String eventType, String routingKey, String aggregateRef,
                                      String payloadJson, String headersJson, Instant now) {
        OutboxEvent e = new OutboxEvent();
        e.eventId = eventId;
        e.eventType = eventType;
        e.routingKey = routingKey;
        e.aggregateRef = aggregateRef;
        e.payload = payloadJson;
        e.headers = headersJson;
        e.createdAt = now;
        e.nextAttemptAt = now;
        e.attempts = 0;
        return e;
    }

    /** The broker confirmed the message. last_error is kept as a trace of earlier failures. */
    public void markPublished(Instant now) {
        this.publishedAt = now;
    }

    /** Count the failure and schedule the next attempt after {@code backoff}. */
    public void markFailed(String error, Instant now, Duration backoff) {
        this.attempts++;
        this.lastError = error == null ? "unknown error"
                : error.length() > MAX_ERROR_LENGTH ? error.substring(0, MAX_ERROR_LENGTH) : error;
        this.nextAttemptAt = now.plus(backoff);
    }

    public boolean isPublished() {
        return publishedAt != null;
    }

    public Long getId() { return id; }
    public UUID getEventId() { return eventId; }
    public String getEventType() { return eventType; }
    public String getRoutingKey() { return routingKey; }
    public String getAggregateRef() { return aggregateRef; }
    public String getPayload() { return payload; }
    public String getHeaders() { return headers; }
    public Instant getCreatedAt() { return createdAt; }
    public Instant getPublishedAt() { return publishedAt; }
    public int getAttempts() { return attempts; }
    public Instant getNextAttemptAt() { return nextAttemptAt; }
    public String getLastError() { return lastError; }
}
