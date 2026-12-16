package com.smarttrip.booking.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;

/** The client never sends a price: total cost is always computed server-side from the hotel's rate. */
public record BookingRequest(
        @NotNull @Positive Integer userId,
        @NotNull @Positive Integer hotelId,
        @NotNull @Min(1) @Max(30) Integer nights
) {
}
