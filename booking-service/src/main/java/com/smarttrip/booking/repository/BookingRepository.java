package com.smarttrip.booking.repository;

import com.smarttrip.booking.entity.Booking;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;

public interface BookingRepository extends JpaRepository<Booking, Integer> {

    @Query("select b from Booking b join fetch b.hotel where b.userId = :userId order by b.createdAt desc, b.id desc")
    List<Booking> findAllByUserIdWithHotel(@Param("userId") Integer userId);
}
