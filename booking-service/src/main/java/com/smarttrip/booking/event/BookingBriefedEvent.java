package com.smarttrip.booking.event;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;

import java.util.UUID;

/**
 * Integration event consumed from exchange smarttrip.events, routing key booking.briefed
 * (queue smarttrip.booking.briefed). Produced by ai-service once it has generated the
 * AI packing &amp; local travel briefing for a confirmed booking.
 * <p>
 * Idempotency: the briefing is written with {@code UPDATE ... WHERE ai_briefing IS NULL}, so a
 * redelivered or duplicated event never overwrites an existing briefing.
 *
 * @param sourceEventId eventId of the BookingConfirmedEvent that caused this one (tracing, optional)
 */
public record BookingBriefedEvent(
        @NotNull UUID eventId,
        @NotNull UUID bookingRef,
        @NotBlank String briefing,
        UUID sourceEventId
) {
}
