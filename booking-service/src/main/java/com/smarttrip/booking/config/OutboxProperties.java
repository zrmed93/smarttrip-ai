package com.smarttrip.booking.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * smarttrip.outbox.* (application.yml, OUTBOX_* environment variables).
 *
 * @param batchSize       rows claimed per relay transaction
 * @param pollInterval    pause between relay runs (a run drains full batches back to back)
 * @param confirmTimeout  how long a batch waits for publisher confirms before counting a failure
 * @param initialBackoff  delay before the first retry; doubles per failed attempt
 * @param maxBackoff      upper bound of the retry delay (the relay never gives up on a row)
 * @param retention       how long published rows are kept before the cleanup job deletes them
 * @param cleanupInterval pause between cleanup runs
 */
@ConfigurationProperties(prefix = "smarttrip.outbox")
public record OutboxProperties(
        int batchSize,
        Duration pollInterval,
        Duration confirmTimeout,
        Duration initialBackoff,
        Duration maxBackoff,
        Duration retention,
        Duration cleanupInterval
) {

    public OutboxProperties {
        if (batchSize < 1) throw new IllegalArgumentException("smarttrip.outbox.batch-size must be >= 1");
        requirePositive("poll-interval", pollInterval);
        requirePositive("confirm-timeout", confirmTimeout);
        requirePositive("initial-backoff", initialBackoff);
        requirePositive("max-backoff", maxBackoff);
        requirePositive("retention", retention);
        requirePositive("cleanup-interval", cleanupInterval);
    }

    /** Retry delay after the {@code attempt}-th failure (1-based): initial x 2^(attempt-1), capped at max. */
    public Duration backoffFor(int attempt) {
        Duration delay = initialBackoff.multipliedBy(1L << Math.min(Math.max(attempt, 1) - 1, 30));
        return delay.compareTo(maxBackoff) > 0 ? maxBackoff : delay;
    }

    private static void requirePositive(String name, Duration value) {
        if (value == null || value.isNegative() || value.isZero()) {
            throw new IllegalArgumentException("smarttrip.outbox." + name + " must be a positive duration");
        }
    }
}
