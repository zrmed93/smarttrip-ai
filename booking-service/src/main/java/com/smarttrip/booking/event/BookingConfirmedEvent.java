package com.smarttrip.booking.event;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Integration event published to exchange smarttrip.events with routing key booking.confirmed.
 * eventId is unique per publication and is the consumer's idempotency key (also sent as the AMQP message-id).
 * <p>
 * The payload carries everything ai-service needs for the briefing, so it never reads booking_db
 * (database-per-service). Fields after {@code nights} were added later: consumers treat them as optional.
 */
public record BookingConfirmedEvent(
        UUID eventId,
        UUID bookingRef,
        String hotelName,
        String city,
        Integer nights,
        Integer stars,
        Boolean freeCancellation,
        BigDecimal totalCost,
        String travellerName,
        LocalDateTime confirmedAt
) {
}
