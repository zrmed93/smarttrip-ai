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
        String bookingBriefedDeadLetterRoutingKey
) {
}
