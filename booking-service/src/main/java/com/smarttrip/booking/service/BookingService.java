package com.smarttrip.booking.service;

import com.smarttrip.booking.dto.BookingConfirmationResponse;
import com.smarttrip.booking.dto.BookingRequest;
import com.smarttrip.booking.dto.BookingResponse;
import com.smarttrip.booking.entity.Booking;
import com.smarttrip.booking.entity.Hotel;
import com.smarttrip.booking.entity.UserWallet;
import com.smarttrip.booking.event.BookingConfirmedEvent;
import com.smarttrip.booking.exception.ResourceNotFoundException;
import com.smarttrip.booking.messaging.BookingEventPublisher;
import com.smarttrip.booking.repository.BookingRepository;
import com.smarttrip.booking.repository.HotelRepository;
import com.smarttrip.booking.repository.UserWalletRepository;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.math.BigDecimal;
import java.util.List;
import java.util.UUID;

@Service
public class BookingService {

    private static final Logger log = LoggerFactory.getLogger(BookingService.class);

    private final BookingRepository bookingRepository;
    private final HotelRepository hotelRepository;
    private final UserWalletRepository walletRepository;
    private final BookingEventPublisher bookingEvents;
    private final Counter bookingsConfirmed;

    public BookingService(BookingRepository bookingRepository,
                          HotelRepository hotelRepository,
                          UserWalletRepository walletRepository,
                          BookingEventPublisher bookingEvents,
                          MeterRegistry meterRegistry) {
        this.bookingRepository = bookingRepository;
        this.hotelRepository = hotelRepository;
        this.walletRepository = walletRepository;
        this.bookingEvents = bookingEvents;
        this.bookingsConfirmed = Counter.builder("smarttrip.bookings.confirmed")
                .description("Bookings paid with the wallet and committed")
                .register(meterRegistry);
    }

    /**
     * Validate balance, debit the wallet and persist the booking atomically.
     * The wallet row is locked (SELECT ... FOR UPDATE) so concurrent bookings cannot overspend.
     * BookingConfirmedEvent is written to outbox_events in this same transaction (Transactional Outbox)
     * and relayed to RabbitMQ by OutboxRelay after commit, even if the broker is down right now.
     * If anything throws, nothing is debited, saved or recorded for publishing.
     */
    @Transactional
    public BookingConfirmationResponse createBooking(BookingRequest request) {
        Hotel hotel = hotelRepository.findById(request.hotelId())
                .orElseThrow(() -> new ResourceNotFoundException("Hotel", request.hotelId()));
        UserWallet wallet = walletRepository.findByIdForUpdate(request.userId())
                .orElseThrow(() -> new ResourceNotFoundException("Wallet", request.userId()));

        BigDecimal totalCost = hotel.getPricePerNight().multiply(BigDecimal.valueOf(request.nights()));
        wallet.debit(totalCost); // throws InsufficientFundsException -> rollback

        Booking booking = bookingRepository.save(Booking.confirmed(wallet.getUserId(), hotel, request.nights(), totalCost));

        bookingEvents.bookingConfirmed(new BookingConfirmedEvent(
                UUID.randomUUID(), booking.getBookingRef(), hotel.getName(), hotel.getCity(), booking.getNights(),
                hotel.getStars(), hotel.isFreeCancellation(), totalCost, wallet.getFullName(), booking.getCreatedAt()));

        log.info("Booking {} confirmed: user={} hotel={} nights={} total={} TND remaining={} TND",
                booking.getBookingRef(), wallet.getUserId(), hotel.getId(), booking.getNights(), totalCost, wallet.getBalance());
        countAfterCommit();

        return new BookingConfirmationResponse(BookingResponse.from(booking), wallet.getBalance());
    }

    /** Counts the booking only once it is committed (a rolled-back booking never happened). */
    private void countAfterCommit() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    bookingsConfirmed.increment();
                }
            });
        } else {
            bookingsConfirmed.increment(); // unit tests: no transaction manager
        }
    }

    @Transactional(readOnly = true)
    public List<BookingResponse> getBookingsForUser(Integer userId) {
        if (!walletRepository.existsById(userId)) {
            throw new ResourceNotFoundException("User", userId);
        }
        return bookingRepository.findAllByUserIdWithHotel(userId).stream()
                .map(BookingResponse::from)
                .toList();
    }
}
