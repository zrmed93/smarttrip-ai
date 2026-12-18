package com.smarttrip.booking.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "smarttrip.messaging")
public record MessagingProperties(
        String exchange,
        String bookingConfirmedQueue,
        String bookingConfirmedRoutingKey,
        String deadLetterExchange,
        String deadLetterQueue,
        String deadLetterRoutingKey,
        String bookingBriefedQueue,
        String bookingBriefedRoutingKey,
        String bookingBriefedDeadLetterRoutingKey,
        /** x-delivery-limit of the quorum event queues; must equal QUORUM_DELIVERY_LIMIT in ai-service app-config.ts. */
        int deliveryLimit
) {
}
