package com.smarttrip.booking.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.math.BigDecimal;

/** JPA entity for the read-only hotel catalogue (seeded by db/init.sql). Never exposed over REST. */
@Entity
@Table(name = "hotels")
public class Hotel {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Integer id;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false)
    private String city;

    @Column(nullable = false)
    private Integer stars;

    @Column(name = "price_per_night", nullable = false, precision = 10, scale = 2)
    private BigDecimal pricePerNight;

    @Column(name = "free_cancellation", nullable = false)
    private boolean freeCancellation;

    protected Hotel() {
        // for JPA
    }

    public Hotel(String name, String city, Integer stars, BigDecimal pricePerNight, boolean freeCancellation) {
        this.name = name;
        this.city = city;
        this.stars = stars;
        this.pricePerNight = pricePerNight;
        this.freeCancellation = freeCancellation;
    }

    public Integer getId() { return id; }
    public String getName() { return name; }
    public String getCity() { return city; }
    public Integer getStars() { return stars; }
    public BigDecimal getPricePerNight() { return pricePerNight; }
    public boolean isFreeCancellation() { return freeCancellation; }
}
