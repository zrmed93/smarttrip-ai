package com.smarttrip.booking.service;

import com.smarttrip.booking.dto.BookingConfirmationResponse;
import com.smarttrip.booking.dto.BookingRequest;
import com.smarttrip.booking.entity.Booking;
import com.smarttrip.booking.entity.Hotel;
import com.smarttrip.booking.entity.UserWallet;
import com.smarttrip.booking.event.BookingConfirmedEvent;
import com.smarttrip.booking.exception.InsufficientFundsException;
import com.smarttrip.booking.exception.ResourceNotFoundException;
import com.smarttrip.booking.messaging.BookingEventPublisher;
import com.smarttrip.booking.repository.BookingRepository;
import com.smarttrip.booking.repository.HotelRepository;
import com.smarttrip.booking.repository.UserWalletRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;

import java.math.BigDecimal;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class BookingServiceTest {

    @Mock private BookingRepository bookingRepository;
    @Mock private HotelRepository hotelRepository;
    @Mock private UserWalletRepository walletRepository;
    @Mock private BookingEventPublisher bookingEvents;
    @Spy private SimpleMeterRegistry meterRegistry = new SimpleMeterRegistry();

    @InjectMocks private BookingService bookingService;

    private Hotel hotel;
    private UserWallet wallet;

    @BeforeEach
    void setUp() {
        hotel = new Hotel("Les Orangers Garden Hotel", "Hammamet", 3, new BigDecimal("160.00"), true);
        ReflectionTestUtils.setField(hotel, "id", 4);
        wallet = new UserWallet(1, "Ahmed Ben Ali", new BigDecimal("1500.00"));
    }

    @Test
    void createBookingDebitsWalletSavesBookingAndRecordsEvent() {
        when(hotelRepository.findById(4)).thenReturn(Optional.of(hotel));
        when(walletRepository.findByIdForUpdate(1)).thenReturn(Optional.of(wallet));
        when(bookingRepository.save(any(Booking.class))).thenAnswer(inv -> inv.getArgument(0));

        BookingConfirmationResponse result = bookingService.createBooking(new BookingRequest(1, 4, 3));

        // 160.00 x 3 = 480.00, computed server-side
        assertThat(result.booking().totalCost()).isEqualByComparingTo("480.00");
        assertThat(result.remainingBalance()).isEqualByComparingTo("1020.00");
        assertThat(wallet.getBalance()).isEqualByComparingTo("1020.00");
        assertThat(result.booking().status()).isEqualTo("CONFIRMED");
        assertThat(result.booking().bookingRef()).isNotNull();
        assertThat(result.booking().aiBriefingReady()).isFalse();

        ArgumentCaptor<BookingConfirmedEvent> event = ArgumentCaptor.forClass(BookingConfirmedEvent.class);
        verify(bookingEvents).bookingConfirmed(event.capture());
        assertThat(event.getValue().eventId()).isNotNull();
        assertThat(event.getValue().bookingRef()).isEqualTo(result.booking().bookingRef());
        assertThat(event.getValue().hotelName()).isEqualTo("Les Orangers Garden Hotel");
        assertThat(event.getValue().city()).isEqualTo("Hammamet");
        assertThat(event.getValue().nights()).isEqualTo(3);
        assertThat(event.getValue().stars()).isEqualTo(3);
        assertThat(event.getValue().freeCancellation()).isTrue();
        assertThat(event.getValue().totalCost()).isEqualByComparingTo("480.00");
        assertThat(event.getValue().travellerName()).isEqualTo("Ahmed Ben Ali");
        assertThat(event.getValue().confirmedAt()).isNotNull();
        assertThat(meterRegistry.get("smarttrip.bookings.confirmed").counter().count()).isEqualTo(1.0);
    }

    @Test
    void createBookingWithInsufficientFundsSavesAndRecordsNothing() {
        when(hotelRepository.findById(4)).thenReturn(Optional.of(hotel));
        when(walletRepository.findByIdForUpdate(1)).thenReturn(Optional.of(wallet));

        // 160.00 x 10 = 1600.00 > 1500.00
        assertThatThrownBy(() -> bookingService.createBooking(new BookingRequest(1, 4, 10)))
                .isInstanceOf(InsufficientFundsException.class);

        assertThat(wallet.getBalance()).isEqualByComparingTo("1500.00");
        verify(bookingRepository, never()).save(any());
        verifyNoInteractions(bookingEvents);
        assertThat(meterRegistry.get("smarttrip.bookings.confirmed").counter().count()).isZero();
    }

    @Test
    void createBookingForUnknownHotelThrowsNotFoundBeforeLockingWallet() {
        when(hotelRepository.findById(99)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> bookingService.createBooking(new BookingRequest(1, 99, 1)))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessageContaining("Hotel");

        verify(walletRepository, never()).findByIdForUpdate(any());
        verifyNoInteractions(bookingEvents);
    }

    @Test
    void createBookingForUnknownWalletThrowsNotFound() {
        when(hotelRepository.findById(4)).thenReturn(Optional.of(hotel));
        when(walletRepository.findByIdForUpdate(42)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> bookingService.createBooking(new BookingRequest(42, 4, 1)))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessageContaining("Wallet");

        verify(bookingRepository, never()).save(any());
        verifyNoInteractions(bookingEvents);
    }

    @Test
    void getBookingsForUnknownUserThrowsNotFound() {
        when(walletRepository.existsById(42)).thenReturn(false);

        assertThatThrownBy(() -> bookingService.getBookingsForUser(42))
                .isInstanceOf(ResourceNotFoundException.class);

        verifyNoInteractions(bookingRepository);
    }
}
