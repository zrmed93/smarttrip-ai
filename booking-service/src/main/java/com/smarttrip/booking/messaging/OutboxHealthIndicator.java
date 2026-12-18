package com.smarttrip.booking.messaging;

import com.smarttrip.booking.repository.OutboxBacklog;
import com.smarttrip.booking.repository.OutboxEventRepository;
import org.springframework.boot.health.contributor.AbstractHealthIndicator;
import org.springframework.boot.health.contributor.Health;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;

/**
 * "outbox" component of /actuator/health: pending (unpublished) rows and the age of the oldest one.
 * <p>
 * It stays UP while events are merely waiting (e.g. RabbitMQ is down: the rabbit component already says
 * so); a growing oldestPendingAgeSeconds is the signal to alert on. It is not part of the readiness
 * group, so a backlog never takes the pod out of the load balancer. DOWN only if the query fails.
 */
@Component
public class OutboxHealthIndicator extends AbstractHealthIndicator {

    private final OutboxEventRepository repository;

    public OutboxHealthIndicator(OutboxEventRepository repository) {
        super("Outbox health check failed");
        this.repository = repository;
    }

    @Override
    protected void doHealthCheck(Health.Builder builder) {
        OutboxBacklog backlog = repository.backlog();
        long pending = backlog.pending() == null ? 0 : backlog.pending();
        builder.up().withDetail("pending", pending);
        if (backlog.oldestCreatedAt() != null) {
            Duration age = Duration.between(backlog.oldestCreatedAt(), Instant.now());
            builder.withDetail("oldestPendingAgeSeconds", Math.max(0, age.toSeconds()))
                    .withDetail("oldestPendingCreatedAt", backlog.oldestCreatedAt().toString());
        } else {
            builder.withDetail("oldestPendingAgeSeconds", 0L);
        }
    }
}
