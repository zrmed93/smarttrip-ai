package com.smarttrip.booking.messaging;

import com.smarttrip.booking.repository.OutboxBacklog;
import com.smarttrip.booking.repository.OutboxEventRepository;
import org.junit.jupiter.api.Test;
import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.Status;

import java.time.Duration;
import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class OutboxHealthIndicatorTest {

    private final OutboxEventRepository repository = mock(OutboxEventRepository.class);
    private final OutboxHealthIndicator indicator = new OutboxHealthIndicator(repository);

    @Test
    void reportsPendingCountAndOldestAgeWhileStayingUp() {
        when(repository.backlog()).thenReturn(new OutboxBacklog(3L, Instant.now().minus(Duration.ofSeconds(90))));

        Health health = indicator.health();

        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(health.getDetails()).containsEntry("pending", 3L);
        assertThat((Long) health.getDetails().get("oldestPendingAgeSeconds")).isBetween(89L, 95L);
        assertThat(health.getDetails()).containsKey("oldestPendingCreatedAt");
    }

    @Test
    void emptyOutboxHasZeroAge() {
        when(repository.backlog()).thenReturn(new OutboxBacklog(0L, null));

        Health health = indicator.health();

        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(health.getDetails()).containsEntry("pending", 0L).containsEntry("oldestPendingAgeSeconds", 0L);
    }

    @Test
    void failingQueryIsDown() {
        when(repository.backlog()).thenThrow(new IllegalStateException("db gone"));

        assertThat(indicator.health().getStatus()).isEqualTo(Status.DOWN);
    }
}
