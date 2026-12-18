package com.smarttrip.booking.observability;

import com.smarttrip.booking.repository.OutboxBacklog;
import com.smarttrip.booking.repository.OutboxEventRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class OutboxBacklogMetricsTest {

    private final OutboxEventRepository repository = mock(OutboxEventRepository.class);
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();

    OutboxBacklogMetricsTest() {
        new OutboxBacklogMetrics(repository).bindTo(registry);
    }

    @Test
    void reportsPendingRowsAndTheAgeOfTheOldestOne() {
        when(repository.backlog()).thenReturn(new OutboxBacklog(3L, Instant.now().minusSeconds(90)));

        assertThat(registry.get("smarttrip.outbox.pending").gauge().value()).isEqualTo(3.0);
        assertThat(registry.get("smarttrip.outbox.oldest.pending.age").gauge().value()).isCloseTo(90.0, within(5.0));
    }

    @Test
    void emptyBacklogIsZero() {
        when(repository.backlog()).thenReturn(new OutboxBacklog(0L, null));

        assertThat(registry.get("smarttrip.outbox.pending").gauge().value()).isZero();
        assertThat(registry.get("smarttrip.outbox.oldest.pending.age").gauge().value()).isZero();
    }
}
