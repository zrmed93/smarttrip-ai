package com.smarttrip.booking.repository;

import com.smarttrip.booking.entity.Booking;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.UUID;

public interface BookingRepository extends JpaRepository<Booking, Integer> {

    @Query("select b from Booking b join fetch b.hotel where b.userId = :userId order by b.createdAt desc, b.id desc")
    List<Booking> findAllByUserIdWithHotel(@Param("userId") Integer userId);

    boolean existsByBookingRef(UUID bookingRef);

    /**
     * Idempotent write of the AI briefing: only the first booking.briefed delivery wins.
     * Native SQL because ai_briefing is mapped read-only (updatable = false) on the entity.
     *
     * @return 1 when the briefing was stored, 0 when the booking is unknown or already briefed
     */
    @Modifying
    @Query(value = "UPDATE bookings SET ai_briefing = :briefing WHERE booking_ref = :bookingRef AND ai_briefing IS NULL",
            nativeQuery = true)
    int setAiBriefingIfAbsent(@Param("bookingRef") UUID bookingRef, @Param("briefing") String briefing);
}
