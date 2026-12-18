package com.smarttrip.booking.controller;

import com.smarttrip.booking.dto.HotelResponse;
import com.smarttrip.booking.service.HotelService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.math.BigDecimal;
import java.util.List;

import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(HotelController.class)
class HotelControllerTest {

    @Autowired private MockMvc mockMvc;

    @MockitoBean private HotelService hotelService;

    @Test
    void searchPassesFiltersToService() throws Exception {
        when(hotelService.search("Hammamet", new BigDecimal("200")))
                .thenReturn(List.of(new HotelResponse(4, "Les Orangers Garden Hotel", "Hammamet", 3,
                        new BigDecimal("160.00"), true)));

        mockMvc.perform(get("/api/core/hotels").param("city", "Hammamet").param("maxPrice", "200"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].id").value(4))
                .andExpect(jsonPath("$[0].pricePerNight").value(160.00))
                .andExpect(jsonPath("$[0].freeCancellation").value(true));
    }

    @Test
    void nonNumericMaxPriceReturns400() throws Exception {
        mockMvc.perform(get("/api/core/hotels").param("maxPrice", "cheap"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.title").value("Bad request"));

        verifyNoInteractions(hotelService);
    }

    @Test
    void negativeOrZeroMaxPriceIsRejectedBeforeReachingTheService() throws Exception {
        for (String bad : new String[]{"-50", "0"}) {
            mockMvc.perform(get("/api/core/hotels").param("maxPrice", bad))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.title").value("Validation failed"))
                    .andExpect(jsonPath("$.errors.maxPrice").exists());
        }
        verifyNoInteractions(hotelService);
    }

    @Test
    void overlongCityIsRejected() throws Exception {
        mockMvc.perform(get("/api/core/hotels").param("city", "x".repeat(61)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors.city").exists());
        verifyNoInteractions(hotelService);
    }

    @Test
    void sqlMetacharactersInCityAreTreatedAsPlainData() throws Exception {
        String payload = "Tunis' OR '1'='1";
        when(hotelService.search(payload, null)).thenReturn(List.of());

        mockMvc.perform(get("/api/core/hotels").param("city", payload))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(0));
    }
}
