package com.smarttrip.booking.entity;

import com.smarttrip.booking.exception.InsufficientFundsException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

import java.math.BigDecimal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class UserWalletTest {

    private final UserWallet wallet = new UserWallet(1, "Ahmed Ben Ali", new BigDecimal("1500.00"));

    @Test
    void debitSubtractsAmountFromBalance() {
        wallet.debit(new BigDecimal("480.00"));

        assertThat(wallet.getBalance()).isEqualByComparingTo("1020.00");
    }

    @Test
    void debitOfExactBalanceLeavesZero() {
        wallet.debit(new BigDecimal("1500.00"));

        assertThat(wallet.getBalance()).isEqualByComparingTo("0");
    }

    @Test
    void debitAboveBalanceThrowsAndLeavesBalanceUntouched() {
        assertThatThrownBy(() -> wallet.debit(new BigDecimal("1500.01")))
                .isInstanceOf(InsufficientFundsException.class)
                .satisfies(ex -> {
                    InsufficientFundsException e = (InsufficientFundsException) ex;
                    assertThat(e.getBalance()).isEqualByComparingTo("1500.00");
                    assertThat(e.getRequired()).isEqualByComparingTo("1500.01");
                });

        assertThat(wallet.getBalance()).isEqualByComparingTo("1500.00");
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {"0", "-10.00"})
    void debitRejectsNonPositiveAmounts(BigDecimal amount) {
        assertThatThrownBy(() -> wallet.debit(amount)).isInstanceOf(IllegalArgumentException.class);

        assertThat(wallet.getBalance()).isEqualByComparingTo("1500.00");
    }
}
