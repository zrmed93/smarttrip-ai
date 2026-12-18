package com.smarttrip.booking.controller;

import com.smarttrip.booking.dto.BookingConfirmationResponse;
import com.smarttrip.booking.dto.BookingRequest;
import com.smarttrip.booking.dto.BookingResponse;
import com.smarttrip.booking.service.BookingService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.constraints.Positive;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@Tag(name = "Bookings", description = "Book hotels and pay with the wallet")
@RestController
@RequestMapping("/api/core/bookings")
public class BookingController {

    private final BookingService bookingService;

    public BookingController(BookingService bookingService) {
        this.bookingService = bookingService;
    }

    @Operation(summary = "Book a hotel and pay with the wallet",
            description = "Total = price per night x nights, computed server-side. Validates the balance, debits the wallet "
                    + "and saves the booking in one transaction, then publishes booking.confirmed to RabbitMQ.")
    @ApiResponse(responseCode = "201", description = "Booking confirmed and wallet debited")
    @ApiResponse(responseCode = "400", description = "Invalid request body",
            content = @Content(mediaType = "application/problem+json", schema = @Schema(implementation = ProblemDetail.class)))
    @ApiResponse(responseCode = "404", description = "Hotel or wallet not found",
            content = @Content(mediaType = "application/problem+json", schema = @Schema(implementation = ProblemDetail.class)))
    @ApiResponse(responseCode = "422", description = "Insufficient funds (nothing is debited)",
            content = @Content(mediaType = "application/problem+json", schema = @Schema(implementation = ProblemDetail.class)))
    @PostMapping
    public ResponseEntity<BookingConfirmationResponse> create(@Valid @RequestBody BookingRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(bookingService.createBooking(request));
    }

    @Operation(summary = "List a user's bookings, newest first",
            description = "aiBriefing is null until ai-service has processed the booking.confirmed event.")
    @ApiResponse(responseCode = "200", description = "Bookings (possibly empty)")
    @ApiResponse(responseCode = "404", description = "Unknown user",
            content = @Content(mediaType = "application/problem+json", schema = @Schema(implementation = ProblemDetail.class)))
    @GetMapping("/{userId}")
    public List<BookingResponse> listForUser(@Parameter(example = "1") @PathVariable @Positive Integer userId) {
        return bookingService.getBookingsForUser(userId);
    }
}
