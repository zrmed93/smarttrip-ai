package com.smarttrip.booking.repository;

import com.smarttrip.booking.entity.UserWallet;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.Optional;

public interface UserWalletRepository extends JpaRepository<UserWallet, Integer> {

    /** SELECT ... FOR UPDATE: serialises concurrent bookings on the same wallet (no double spend). */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select w from UserWallet w where w.userId = :userId")
    Optional<UserWallet> findByIdForUpdate(@Param("userId") Integer userId);
}
