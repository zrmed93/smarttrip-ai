package com.smarttrip.booking.dto;

import com.smarttrip.booking.entity.UserWallet;

import java.math.BigDecimal;

public record WalletResponse(Integer userId, String fullName, BigDecimal balance, String currency) {

    public static WalletResponse from(UserWallet w) {
        return new WalletResponse(w.getUserId(), w.getFullName(), w.getBalance(), "TND");
    }
}
