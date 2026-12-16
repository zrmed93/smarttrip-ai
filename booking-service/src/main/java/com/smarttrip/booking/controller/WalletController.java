package com.smarttrip.booking.controller;

import com.smarttrip.booking.dto.WalletResponse;
import com.smarttrip.booking.service.WalletService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/core/wallets")
public class WalletController {

    private final WalletService walletService;

    public WalletController(WalletService walletService) {
        this.walletService = walletService;
    }

    @GetMapping("/{userId}")
    public WalletResponse getWallet(@PathVariable Integer userId) {
        return walletService.getWallet(userId);
    }
}
