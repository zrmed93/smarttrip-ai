package com.smarttrip.booking.service;

import com.smarttrip.booking.dto.WalletResponse;
import com.smarttrip.booking.exception.ResourceNotFoundException;
import com.smarttrip.booking.repository.UserWalletRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
public class WalletService {

    private final UserWalletRepository walletRepository;

    public WalletService(UserWalletRepository walletRepository) {
        this.walletRepository = walletRepository;
    }

    public WalletResponse getWallet(Integer userId) {
        return walletRepository.findById(userId)
                .map(WalletResponse::from)
                .orElseThrow(() -> new ResourceNotFoundException("Wallet", userId));
    }
}
