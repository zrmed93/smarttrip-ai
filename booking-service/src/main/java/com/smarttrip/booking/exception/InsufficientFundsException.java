package com.smarttrip.booking.exception;

import java.math.BigDecimal;

public class InsufficientFundsException extends RuntimeException {

    private final BigDecimal balance;
    private final BigDecimal required;

    public InsufficientFundsException(Integer userId, BigDecimal balance, BigDecimal required) {
        super("Insufficient funds for user " + userId + ": balance " + balance + " TND, required " + required + " TND");
        this.balance = balance;
        this.required = required;
    }

    public BigDecimal getBalance() { return balance; }
    public BigDecimal getRequired() { return required; }
}
