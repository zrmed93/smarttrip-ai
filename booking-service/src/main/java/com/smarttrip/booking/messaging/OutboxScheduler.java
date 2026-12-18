package com.smarttrip.booking.messaging;

import com.smarttrip.booking.config.OutboxProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.SchedulingConfigurer;
import org.springframework.scheduling.config.FixedDelayTask;
import org.springframework.scheduling.config.ScheduledTaskRegistrar;
import org.springframework.stereotype.Component;

/**
 * Drives OutboxRelay on Spring's scheduler (@EnableScheduling on BookingServiceApplication), with the
 * intervals taken from smarttrip.outbox.* as typed Durations. Fixed delay: a run never overlaps the
 * previous one on this instance; other replicas are kept apart by FOR UPDATE SKIP LOCKED.
 */
@Component
public class OutboxScheduler implements SchedulingConfigurer {

    private static final Logger log = LoggerFactory.getLogger(OutboxScheduler.class);

    private final OutboxRelay relay;
    private final OutboxProperties props;

    public OutboxScheduler(OutboxRelay relay, OutboxProperties props) {
        this.relay = relay;
        this.props = props;
    }

    @Override
    public void configureTasks(ScheduledTaskRegistrar registrar) {
        registrar.addFixedDelayTask(new FixedDelayTask(this::relayPending, props.pollInterval(), props.pollInterval()));
        registrar.addFixedDelayTask(new FixedDelayTask(this::purgePublished, props.cleanupInterval(), props.cleanupInterval()));
    }

    /** Drains full batches back to back, so a backlog clears without waiting one poll interval per batch. */
    void relayPending() {
        try {
            int published;
            do {
                published = relay.relayBatch();
            } while (published == props.batchSize());
        } catch (RuntimeException ex) {
            // e.g. the database is unreachable: the rows stay pending, the next run tries again.
            log.warn("Outbox: relay run failed: {}", ex.toString());
        }
    }

    void purgePublished() {
        try {
            relay.purgePublished();
        } catch (RuntimeException ex) {
            log.warn("Outbox: cleanup run failed: {}", ex.toString());
        }
    }
}
