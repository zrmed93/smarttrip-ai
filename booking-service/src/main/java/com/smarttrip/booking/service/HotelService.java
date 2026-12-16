package com.smarttrip.booking.service;

import com.smarttrip.booking.dto.HotelResponse;
import com.smarttrip.booking.entity.Hotel;
import com.smarttrip.booking.repository.HotelRepository;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;

@Service
@Transactional(readOnly = true)
public class HotelService {

    private final HotelRepository hotelRepository;

    public HotelService(HotelRepository hotelRepository) {
        this.hotelRepository = hotelRepository;
    }

    public List<HotelResponse> search(String city, BigDecimal maxPrice) {
        List<Specification<Hotel>> filters = new ArrayList<>();
        if (StringUtils.hasText(city)) {
            filters.add(HotelRepository.cityEqualsIgnoreCase(city));
        }
        if (maxPrice != null) {
            filters.add(HotelRepository.priceAtMost(maxPrice));
        }
        return hotelRepository.findAll(Specification.allOf(filters), Sort.by("pricePerNight").ascending())
                .stream()
                .map(HotelResponse::from)
                .toList();
    }
}
