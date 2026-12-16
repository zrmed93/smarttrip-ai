package com.smarttrip.booking.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

@Entity
@Table(name = "bookings")
public class Booking {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Integer id;

    /** Public correlation key, carried in BookingConfirmedEvent. */
    @Column(name = "booking_ref", nullable = false, unique = true, updatable = false)
    private UUID bookingRef;

    @Column(name = "user_id", nullable = false, updatable = false)
    private Integer userId;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "hotel_id", nullable = false, updatable = false)
    private Hotel hotel;

    @Column(nullable = false)
    private Integer nights;

    @Column(name = "total_cost", nullable = false, precision = 10, scale = 2)
    private BigDecimal totalCost;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private BookingStatus status;

    /** Filled asynchronously from the booking.briefed event (BookingBriefingService), never by JPA dirty checking. */
    @Column(name = "ai_briefing", insertable = false, updatable = false)
    private String aiBriefing;

    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    protected Booking() {
        // for JPA
    }

    public static Booking confirmed(Integer userId, Hotel hotel, int nights, BigDecimal totalCost) {
        Booking b = new Booking();
        b.bookingRef = UUID.randomUUID();
        b.userId = userId;
        b.hotel = hotel;
        b.nights = nights;
        b.totalCost = totalCost;
        b.status = BookingStatus.CONFIRMED;
        b.createdAt = LocalDateTime.now();
        return b;
    }

    public Integer getId() { return id; }
    public UUID getBookingRef() { return bookingRef; }
    public Integer getUserId() { return userId; }
    public Hotel getHotel() { return hotel; }
    public Integer getNights() { return nights; }
    public BigDecimal getTotalCost() { return totalCost; }
    public BookingStatus getStatus() { return status; }
    public String getAiBriefing() { return aiBriefing; }
    public LocalDateTime getCreatedAt() { return createdAt; }
}
