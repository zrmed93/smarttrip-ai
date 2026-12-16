package com.smarttrip.booking.dto;

import java.math.BigDecimal;

/** Returned by POST /bookings: the new booking plus the wallet balance after the debit. */
public record BookingConfirmationResponse(BookingResponse booking, BigDecimal remainingBalance) {
}
