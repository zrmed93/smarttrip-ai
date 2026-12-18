package com.smarttrip.booking.controller;

import com.smarttrip.booking.dto.BookingConfirmationResponse;
import com.smarttrip.booking.dto.BookingRequest;
import com.smarttrip.booking.dto.BookingResponse;
import com.smarttrip.booking.exception.InsufficientFundsException;
import com.smarttrip.booking.exception.ResourceNotFoundException;
import com.smarttrip.booking.service.BookingService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Web layer only: routing, JSON (de)serialisation, bean validation and GlobalExceptionHandler. */
@WebMvcTest(BookingController.class)
class BookingControllerTest {

    private static final UUID REF = UUID.fromString("22c9afac-0109-4dd1-8f06-a30a931e8478");

    @Autowired private MockMvc mockMvc;

    @MockitoBean private BookingService bookingService;

    @Test
    void postBookingReturns201WithBookingAndRemainingBalance() throws Exception {
        when(bookingService.createBooking(new BookingRequest(1, 4, 3)))
                .thenReturn(new BookingConfirmationResponse(sampleBooking(), new BigDecimal("1020.00")));

        mockMvc.perform(post("/api/core/bookings")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"userId": 1, "hotelId": 4, "nights": 3}"""))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.booking.bookingRef").value(REF.toString()))
                .andExpect(jsonPath("$.booking.hotelName").value("Les Orangers Garden Hotel"))
                .andExpect(jsonPath("$.booking.totalCost").value(480.00))
                .andExpect(jsonPath("$.booking.aiBriefingReady").value(false))
                .andExpect(jsonPath("$.remainingBalance").value(1020.00));
    }

    @Test
    void postBookingWithInvalidBodyReturns400WithFieldErrors() throws Exception {
        mockMvc.perform(post("/api/core/bookings")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"userId": 1, "nights": 0}"""))
                .andExpect(status().isBadRequest())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.title").value("Validation failed"))
                .andExpect(jsonPath("$.errors.hotelId").exists())
                .andExpect(jsonPath("$.errors.nights").exists());

        verifyNoInteractions(bookingService);
    }

    @Test
    void postBookingWithMalformedJsonReturns400() throws Exception {
        mockMvc.perform(post("/api/core/bookings")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"userId\": 1, \"hotelId\": 4, \"nights\": }"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.title").value("Bad request"));

        verifyNoInteractions(bookingService);
    }

    @Test
    void postBookingWithInsufficientFundsReturns422WithAmounts() throws Exception {
        when(bookingService.createBooking(any()))
                .thenThrow(new InsufficientFundsException(1, new BigDecimal("1500.00"), new BigDecimal("4200.00")));

        mockMvc.perform(post("/api/core/bookings")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"userId": 1, "hotelId": 7, "nights": 10}"""))
                .andExpect(status().isUnprocessableContent())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.title").value("Insufficient funds"))
                .andExpect(jsonPath("$.balance").value(1500.00))
                .andExpect(jsonPath("$.required").value(4200.00));
    }

    @Test
    void postBookingForUnknownHotelReturns404() throws Exception {
        when(bookingService.createBooking(any())).thenThrow(new ResourceNotFoundException("Hotel", 99));

        mockMvc.perform(post("/api/core/bookings")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"userId": 1, "hotelId": 99, "nights": 1}"""))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.detail").value("Hotel with id 99 was not found"));
    }

    @Test
    void getBookingsReturnsUserBookings() throws Exception {
        when(bookingService.getBookingsForUser(1)).thenReturn(List.of(sampleBooking()));

        mockMvc.perform(get("/api/core/bookings/1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].city").value("Hammamet"))
                .andExpect(jsonPath("$[0].aiBriefing").isEmpty());
    }

    @Test
    void nonPositiveUserIdInPathReturns400() throws Exception {
        mockMvc.perform(get("/api/core/bookings/{userId}", -1))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.title").value("Validation failed"))
                .andExpect(jsonPath("$.errors.userId").exists());
        verifyNoInteractions(bookingService);
    }

    @Test
    void negativeNightsOrIdsAreRejected() throws Exception {
        mockMvc.perform(post("/api/core/bookings")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"userId": -1, "hotelId": 0, "nights": -3}"""))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors.userId").exists())
                .andExpect(jsonPath("$.errors.hotelId").exists())
                .andExpect(jsonPath("$.errors.nights").exists());
        verifyNoInteractions(bookingService);
    }

    @Test
    void malformedJsonDoesNotLeakParserDetails() throws Exception {
        mockMvc.perform(post("/api/core/bookings")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"userId\": "))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value("Malformed or missing JSON request body"));
    }

    private static BookingResponse sampleBooking() {
        return new BookingResponse(1, REF, 1, 4, "Les Orangers Garden Hotel", "Hammamet", 3,
                new BigDecimal("480.00"), "CONFIRMED", null, false, LocalDateTime.of(2026, 12, 16, 10, 0));
    }
}
