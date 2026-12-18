package com.smarttrip.booking.messaging;

import com.smarttrip.booking.observability.OutboxTracing;
import com.smarttrip.booking.entity.OutboxEvent;
import com.smarttrip.booking.observability.RequestId;
import com.smarttrip.booking.repository.OutboxEventRepository;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** The request id travels with the outbox row, because the relay publishes later on a scheduler thread. */
class OutboxWriterTest {

    private final OutboxEventRepository repository = mock(OutboxEventRepository.class);
    private final JsonMapper jsonMapper = JsonMapper.builder().build();
    private final OutboxWriter writer = new OutboxWriter(repository, jsonMapper, OutboxTracing.noop());

    OutboxWriterTest() {
        when(repository.save(any(OutboxEvent.class))).thenAnswer(inv -> inv.getArgument(0));
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> headersOf(OutboxEvent row) {
        return jsonMapper.readValue(row.getHeaders(), Map.class);
    }

    @Test
    void storesTheCurrentRequestIdAsTheAmqpHeader() {
        OutboxEvent row;
        try (RequestId.Scope ignored = RequestId.scope("req-outbox-1")) {
            row = writer.append(UUID.randomUUID(), "BookingConfirmed", "booking.confirmed", "ref", Map.of("a", 1));
        }

        assertThat(headersOf(row)).containsEntry("x-request-id", "req-outbox-1");
    }

    @Test
    void storesNoHeaderOutsideARequest() {
        OutboxEvent row = writer.append(UUID.randomUUID(), "BookingConfirmed", "booking.confirmed", "ref", Map.of("a", 1));

        assertThat(headersOf(row)).isEmpty();
    }
}
