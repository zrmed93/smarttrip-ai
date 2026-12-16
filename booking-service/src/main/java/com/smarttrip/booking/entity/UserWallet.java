package com.smarttrip.booking.entity;

import com.smarttrip.booking.exception.InsufficientFundsException;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.math.BigDecimal;

@Entity
@Table(name = "user_wallets")
public class UserWallet {

    @Id
    @Column(name = "user_id")
    private Integer userId;

    @Column(name = "full_name", nullable = false)
    private String fullName;

    @Column(nullable = false, precision = 10, scale = 2)
    private BigDecimal balance;

    protected UserWallet() {
        // for JPA
    }

    public UserWallet(Integer userId, String fullName, BigDecimal balance) {
        this.userId = userId;
        this.fullName = fullName;
        this.balance = balance;
    }

    /** Domain operation: the wallet guards its own invariant (balance never negative). */
    public void debit(BigDecimal amount) {
        if (amount == null || amount.signum() <= 0) {
            throw new IllegalArgumentException("Debit amount must be positive");
        }
        if (balance.compareTo(amount) < 0) {
            throw new InsufficientFundsException(userId, balance, amount);
        }
        balance = balance.subtract(amount);
    }

    public Integer getUserId() { return userId; }
    public String getFullName() { return fullName; }
    public BigDecimal getBalance() { return balance; }
}
