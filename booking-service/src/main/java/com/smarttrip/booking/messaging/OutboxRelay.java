package com.smarttrip.booking.messaging;

import com.smarttrip.booking.config.MessagingProperties;
import com.smarttrip.booking.config.OutboxProperties;
import com.smarttrip.booking.entity.OutboxEvent;
import com.smarttrip.booking.observability.RequestId;
import com.smarttrip.booking.repository.OutboxEventRepository;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.AmqpConnectException;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.core.ReturnedMessage;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Polling relay of the Transactional Outbox (driven by OutboxScheduler).
 * <p>
 * One run = one transaction: claim due rows with SELECT ... FOR UPDATE SKIP LOCKED, publish each one,
 * wait for the publisher confirms, then set published_at. A nack, an unroutable return (mandatory=true),
 * a confirm timeout or an unreachable broker counts a failed attempt and schedules a retry with
 * exponential backoff. Rows are never given up on: the backlog is visible in /actuator/health.
 * <p>
 * Delivery is at-least-once: if the broker received a message whose confirm timed out, or the commit
 * after the confirm fails, the row is sent again with the same eventId (= message-id), which consumers
 * de-duplicate.
 * <p>
 * Metrics: smarttrip_outbox_published_total and smarttrip_outbox_publish_failures_total (per attempt; the
 * backlog gauges are in OutboxBacklogMetrics). Per-row log lines carry the row's stored request id.
 */
@Component
public class OutboxRelay {

    private static final Logger log = LoggerFactory.getLogger(OutboxRelay.class);
    private static final TypeReference<Map<String, String>> HEADERS_TYPE = new TypeReference<>() {
    };

    private final OutboxEventRepository repository;
    private final RabbitTemplate rabbitTemplate;
    private final MessagingProperties messaging;
    private final OutboxProperties props;
    private final JsonMapper jsonMapper;
    private final Counter publishedCounter;
    private final Counter failureCounter;

    public OutboxRelay(OutboxEventRepository repository, RabbitTemplate rabbitTemplate, MessagingProperties messaging,
                       OutboxProperties props, JsonMapper jsonMapper, MeterRegistry meterRegistry) {
        this.repository = repository;
        this.rabbitTemplate = rabbitTemplate;
        this.messaging = messaging;
        this.props = props;
        this.jsonMapper = jsonMapper;
        this.publishedCounter = Counter.builder("smarttrip.outbox.published")
                .description("Outbox events confirmed by RabbitMQ and marked published")
                .register(meterRegistry);
        this.failureCounter = Counter.builder("smarttrip.outbox.publish.failures")
                .description("Failed outbox publish attempts (nack, unroutable, confirm timeout, broker down); retried with backoff")
                .register(meterRegistry);
    }

    /** @return how many rows were confirmed and marked published in this run */
    @Transactional
    public int relayBatch() {
        List<OutboxEvent> batch = repository.lockNextBatch(Instant.now(), props.batchSize());
        if (batch.isEmpty()) {
            return 0;
        }

        // 1. Send the whole batch, then wait for the confirms together: one confirm round-trip per batch.
        List<InFlight> inFlight = new ArrayList<>(batch.size());
        for (int i = 0; i < batch.size(); i++) {
            OutboxEvent row = batch.get(i);
            CorrelationData correlation = new CorrelationData(row.getEventId().toString());
            try {
                rabbitTemplate.send(messaging.exchange(), row.getRoutingKey(), toMessage(row), correlation);
                inFlight.add(new InFlight(row, correlation));
            } catch (AmqpConnectException ex) {
                // Broker unreachable: the rest of the batch would fail the same way, so don't try each one.
                String error = "broker unreachable: " + rootMessage(ex);
                batch.subList(i, batch.size()).forEach(r -> fail(r, error));
                break;
            } catch (RuntimeException ex) {
                fail(row, "send failed: " + rootMessage(ex));
            }
        }

        // 2. Wait for every confirm against one shared deadline.
        long deadline = System.nanoTime() + props.confirmTimeout().toNanos();
        int published = 0;
        for (InFlight f : inFlight) {
            String error = awaitConfirm(f.correlation(), deadline);
            if (error == null) {
                f.row().markPublished(Instant.now());
                published++;
                publishedCounter.increment();
                try (RequestId.Scope ignored = RequestId.scope(requestIdOf(f.row()))) {
                    log.info("Outbox: published {} eventId={} bookingRef={} afterFailedAttempts={}",
                            f.row().getRoutingKey(), f.row().getEventId(), f.row().getAggregateRef(), f.row().getAttempts());
                }
            } else {
                fail(f.row(), error);
            }
        }
        return published; // dirty checking writes published_at / attempts / last_error at commit
    }

    /** Deletes published rows older than smarttrip.outbox.retention. Pending rows are never deleted. */
    @Transactional
    public int purgePublished() {
        int deleted = repository.deletePublishedBefore(Instant.now().minus(props.retention()));
        if (deleted > 0) {
            log.info("Outbox: deleted {} published rows older than {}", deleted, props.retention());
        }
        return deleted;
    }

    /**
     * The exact AMQP message for a row: body = the stored JSON, message-id = eventId, header eventType,
     * the stored headers (x-request-id), PERSISTENT. No message converter is involved, so there is no
     * __TypeId__ header (the consumer is Node.js).
     */
    public Message toMessage(OutboxEvent row) {
        MessageProperties p = new MessageProperties();
        p.setContentType(MessageProperties.CONTENT_TYPE_JSON);
        p.setContentEncoding(StandardCharsets.UTF_8.name());
        p.setMessageId(row.getEventId().toString());
        p.setDeliveryMode(MessageDeliveryMode.PERSISTENT);
        jsonMapper.readValue(row.getHeaders(), HEADERS_TYPE).forEach(p::setHeader);
        p.setHeader("eventType", row.getEventType());
        return new Message(row.getPayload().getBytes(StandardCharsets.UTF_8), p);
    }

    /** @return null when the broker acked a routed message, otherwise why it counts as a failure */
    private String awaitConfirm(CorrelationData correlation, long deadlineNanos) {
        try {
            CorrelationData.Confirm confirm = correlation.getFuture()
                    .get(Math.max(0, deadlineNanos - System.nanoTime()), TimeUnit.NANOSECONDS);
            // With mandatory=true the broker sends basic.return BEFORE the ack, so getReturned() is already set.
            ReturnedMessage returned = correlation.getReturned();
            if (returned != null) {
                return "unroutable: " + returned.getReplyCode() + " " + returned.getReplyText()
                        + " (exchange=" + returned.getExchange() + ", routingKey=" + returned.getRoutingKey() + ")";
            }
            return confirm.ack() ? null : "nack: " + confirm.reason();
        } catch (TimeoutException ex) {
            return "no publisher confirm within " + props.confirmTimeout();
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            return "interrupted while waiting for the publisher confirm";
        } catch (ExecutionException ex) {
            return "confirm failed: " + rootMessage(ex);
        }
    }

    private void fail(OutboxEvent row, String error) {
        Instant now = Instant.now();
        Duration backoff = props.backoffFor(row.getAttempts() + 1);
        row.markFailed(error, now, backoff);
        failureCounter.increment();
        try (RequestId.Scope ignored = RequestId.scope(requestIdOf(row))) {
            log.warn("Outbox: {} eventId={} bookingRef={} not published (failed attempt {}), retry in {}: {}",
                    row.getRoutingKey(), row.getEventId(), row.getAggregateRef(), row.getAttempts(), backoff, error);
        }
    }

    /** The x-request-id stored with the row (null if none or unreadable: it is only used for logging here). */
    private String requestIdOf(OutboxEvent row) {
        try {
            return RequestId.sanitize(jsonMapper.readValue(row.getHeaders(), HEADERS_TYPE).get(RequestId.AMQP_HEADER));
        } catch (RuntimeException ex) {
            return null;
        }
    }

    private static String rootMessage(Throwable ex) {
        Throwable root = ex;
        while (root.getCause() != null && root.getCause() != root) {
            root = root.getCause();
        }
        return root.getClass().getSimpleName() + (root.getMessage() == null ? "" : ": " + root.getMessage());
    }

    private record InFlight(OutboxEvent row, CorrelationData correlation) {
    }
}
