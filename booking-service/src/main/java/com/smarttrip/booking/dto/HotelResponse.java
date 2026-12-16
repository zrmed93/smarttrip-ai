package com.smarttrip.booking.dto;

import com.smarttrip.booking.entity.Hotel;

import java.math.BigDecimal;

public record HotelResponse(
        Integer id,
        String name,
        String city,
        Integer stars,
        BigDecimal pricePerNight,
        boolean freeCancellation
) {
    public static HotelResponse from(Hotel h) {
        return new HotelResponse(h.getId(), h.getName(), h.getCity(), h.getStars(),
                h.getPricePerNight(), h.isFreeCancellation());
    }
}
