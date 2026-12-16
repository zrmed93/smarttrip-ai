package com.smarttrip.booking.service;

import com.smarttrip.booking.event.BookingBriefedEvent;
import com.smarttrip.booking.exception.ResourceNotFoundException;
import com.smarttrip.booking.repository.BookingRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Applies a booking.briefed event: stores the AI briefing produced by ai-service.
 * booking-service is the only writer of booking_db, so ai-service hands the text over as an event.
 */
@Service
public class BookingBriefingService {

    public enum Outcome { UPDATED, ALREADY_BRIEFED }

    private final BookingRepository bookingRepository;

    public BookingBriefingService(BookingRepository bookingRepository) {
        this.bookingRepository = bookingRepository;
    }

    /**
     * Idempotent: {@code UPDATE ... WHERE ai_briefing IS NULL}, so duplicates and redeliveries are no-ops.
     *
     * @throws ResourceNotFoundException when no booking has this ref (permanent failure: dead-letter)
     */
    @Transactional
    public Outcome applyBriefing(BookingBriefedEvent event) {
        if (bookingRepository.setAiBriefingIfAbsent(event.bookingRef(), event.briefing()) == 1) {
            return Outcome.UPDATED;
        }
        if (!bookingRepository.existsByBookingRef(event.bookingRef())) {
            throw new ResourceNotFoundException("Booking", event.bookingRef());
        }
        return Outcome.ALREADY_BRIEFED;
    }
}
