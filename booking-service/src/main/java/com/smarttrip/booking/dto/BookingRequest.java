package com.smarttrip.booking.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;

/** The client never sends a price: total cost is always computed server-side from the hotel's rate. */
public record BookingRequest(
        @Schema(example = "1") @NotNull @Positive Integer userId,
        @Schema(example = "4", description = "Hotel id from GET /api/core/hotels") @NotNull @Positive Integer hotelId,
        @Schema(example = "3", minimum = "1", maximum = "30") @NotNull @Min(1) @Max(30) Integer nights
) {
}
