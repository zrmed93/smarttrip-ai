package com.smarttrip.booking.dto;

import com.smarttrip.booking.entity.Booking;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

public record BookingResponse(
        Integer id,
        UUID bookingRef,
        Integer userId,
        Integer hotelId,
        String hotelName,
        String city,
        Integer nights,
        BigDecimal totalCost,
        String status,
        String aiBriefing,
        boolean aiBriefingReady,
        LocalDateTime createdAt
) {
    public static BookingResponse from(Booking b) {
        return new BookingResponse(
                b.getId(),
                b.getBookingRef(),
                b.getUserId(),
                b.getHotel().getId(),
                b.getHotel().getName(),
                b.getHotel().getCity(),
                b.getNights(),
                b.getTotalCost(),
                b.getStatus().name(),
                b.getAiBriefing(),
                b.getAiBriefing() != null && !b.getAiBriefing().isBlank(),
                b.getCreatedAt());
    }
}
