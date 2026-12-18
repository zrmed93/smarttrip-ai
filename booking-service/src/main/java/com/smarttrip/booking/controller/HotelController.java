package com.smarttrip.booking.controller;

import com.smarttrip.booking.dto.HotelResponse;
import com.smarttrip.booking.service.HotelService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.math.BigDecimal;
import java.util.List;

@Tag(name = "Hotels", description = "Hotel catalogue")
@RestController
@RequestMapping("/api/core/hotels")
public class HotelController {

    private final HotelService hotelService;

    public HotelController(HotelService hotelService) {
        this.hotelService = hotelService;
    }

    @Operation(summary = "Search hotels", description = "Both filters are optional. Results are sorted by price per night, cheapest first.")
    @GetMapping
    public List<HotelResponse> search(@Parameter(description = "City, case-insensitive", example = "Hammamet")
                                      @RequestParam(required = false) @Size(max = 60) String city,
                                      @Parameter(description = "Maximum price per night in TND", example = "250")
                                      @RequestParam(required = false)
                                      @DecimalMin(value = "0", inclusive = false) @Digits(integer = 8, fraction = 2)
                                      BigDecimal maxPrice) {
        return hotelService.search(city, maxPrice);
    }
}
