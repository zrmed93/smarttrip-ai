package com.smarttrip.booking.controller;

import com.smarttrip.booking.dto.HotelResponse;
import com.smarttrip.booking.service.HotelService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.math.BigDecimal;
import java.util.List;

@RestController
@RequestMapping("/api/core/hotels")
public class HotelController {

    private final HotelService hotelService;

    public HotelController(HotelService hotelService) {
        this.hotelService = hotelService;
    }

    @GetMapping
    public List<HotelResponse> search(@RequestParam(required = false) String city,
                                      @RequestParam(required = false) BigDecimal maxPrice) {
        return hotelService.search(city, maxPrice);
    }
}
