package com.smarttrip.booking.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.core.Queue;

/**
 * Pins the queue arguments. ai-service declares the same queues (amqp-connection.service.spec.ts asserts the
 * same values): RabbitMQ refuses a second declaration whose arguments differ (PRECONDITION_FAILED).
 */
class RabbitMqConfigTest {

    private static final MessagingProperties PROPS = new MessagingProperties("smarttrip.events",
            "smarttrip.booking.confirmed", "booking.confirmed", "smarttrip.dlx", "smarttrip.dlq",
            "booking.confirmed.dead", "smarttrip.booking.briefed", "booking.briefed", "booking.briefed.dead", 10);

    private final RabbitMqConfig config = new RabbitMqConfig();

    @Test
    void bookingConfirmedQueueIsADurableQuorumQueueWithADeliveryLimitAndTheDlx() {
        Queue queue = config.bookingConfirmedQueue(PROPS);

        assertThat(queue.isDurable()).isTrue();
        assertThat(queue.getArguments()).containsExactlyInAnyOrderEntriesOf(Map.of(
                "x-queue-type", "quorum",
                "x-delivery-limit", 10,
                "x-dead-letter-exchange", "smarttrip.dlx",
                "x-dead-letter-routing-key", "booking.confirmed.dead"));
    }

    @Test
    void bookingBriefedQueueIsADurableQuorumQueueWithADeliveryLimitAndTheDlx() {
        Queue queue = config.bookingBriefedQueue(PROPS);

        assertThat(queue.isDurable()).isTrue();
        assertThat(queue.getArguments()).containsExactlyInAnyOrderEntriesOf(Map.of(
                "x-queue-type", "quorum",
                "x-delivery-limit", 10,
                "x-dead-letter-exchange", "smarttrip.dlx",
                "x-dead-letter-routing-key", "booking.briefed.dead"));
    }

    @Test
    void deadLetterQueueIsAQuorumQueueWithNoDeliveryLimit() {
        Queue queue = config.deadLetterQueue(PROPS);

        assertThat(queue.isDurable()).isTrue();
        assertThat(queue.getArguments()).containsExactlyEntriesOf(Map.of("x-queue-type", "quorum"));
    }
}
