package com.smarttrip.booking.service;

import com.smarttrip.booking.event.BookingBriefedEvent;
import com.smarttrip.booking.exception.ResourceNotFoundException;
import com.smarttrip.booking.repository.BookingRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class BookingBriefingServiceTest {

    @Mock private BookingRepository bookingRepository;
    @InjectMocks private BookingBriefingService service;

    private final BookingBriefedEvent event =
            new BookingBriefedEvent(UUID.randomUUID(), UUID.randomUUID(), "### Packing list", null);

    @Test
    void storesBriefingWhenAbsent() {
        when(bookingRepository.setAiBriefingIfAbsent(event.bookingRef(), event.briefing())).thenReturn(1);

        assertThat(service.applyBriefing(event)).isEqualTo(BookingBriefingService.Outcome.UPDATED);
        verify(bookingRepository, never()).existsByBookingRef(event.bookingRef());
    }

    @Test
    void duplicateDeliveryIsANoOp() {
        when(bookingRepository.setAiBriefingIfAbsent(event.bookingRef(), event.briefing())).thenReturn(0);
        when(bookingRepository.existsByBookingRef(event.bookingRef())).thenReturn(true);

        assertThat(service.applyBriefing(event)).isEqualTo(BookingBriefingService.Outcome.ALREADY_BRIEFED);
    }

    @Test
    void unknownBookingIsAPermanentFailure() {
        when(bookingRepository.setAiBriefingIfAbsent(event.bookingRef(), event.briefing())).thenReturn(0);
        when(bookingRepository.existsByBookingRef(event.bookingRef())).thenReturn(false);

        assertThatThrownBy(() -> service.applyBriefing(event)).isInstanceOf(ResourceNotFoundException.class);
    }
}
