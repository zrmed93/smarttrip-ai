package com.smarttrip.booking.event;

import java.util.UUID;

/**
 * Integration event published to exchange smarttrip.events with routing key booking.confirmed.
 * eventId is unique per publication and is the consumer's idempotency key (also sent as the AMQP message-id).
 */
public record BookingConfirmedEvent(
        UUID eventId,
        UUID bookingRef,
        String hotelName,
        String city,
        Integer nights
) {
}
