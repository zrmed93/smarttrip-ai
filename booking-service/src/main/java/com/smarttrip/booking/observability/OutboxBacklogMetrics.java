package com.smarttrip.booking.observability;

import com.smarttrip.booking.repository.OutboxBacklog;
import com.smarttrip.booking.repository.OutboxEventRepository;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.MeterBinder;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;

/**
 * Outbox backlog as Prometheus gauges, read from outbox_events at scrape time (one cheap aggregate over the
 * partial index on pending rows):
 * <ul>
 *   <li>{@code smarttrip_outbox_pending}: unpublished rows</li>
 *   <li>{@code smarttrip_outbox_oldest_pending_age_seconds}: age of the oldest one, 0 when none. The value
 *       to alert on: it grows while RabbitMQ is unreachable or rejects the events.</li>
 * </ul>
 * The same figures are in /actuator/health (components.outbox).
 */
@Component
public class OutboxBacklogMetrics implements MeterBinder {

    private final OutboxEventRepository repository;

    public OutboxBacklogMetrics(OutboxEventRepository repository) {
        this.repository = repository;
    }

    @Override
    public void bindTo(MeterRegistry registry) {
        Gauge.builder("smarttrip.outbox.pending", this, m -> m.backlog().pending() == null ? 0 : m.backlog().pending())
                .description("Outbox events not yet published to RabbitMQ")
                .register(registry);
        Gauge.builder("smarttrip.outbox.oldest.pending.age", this, OutboxBacklogMetrics::oldestPendingAgeSeconds)
                .description("Age of the oldest unpublished outbox event (0 when there is none)")
                .baseUnit("seconds")
                .register(registry);
    }

    double oldestPendingAgeSeconds() {
        Instant oldest = backlog().oldestCreatedAt();
        return oldest == null ? 0 : Math.max(0, Duration.between(oldest, Instant.now()).toMillis() / 1000.0);
    }

    private OutboxBacklog backlog() {
        return repository.backlog();
    }
}
