package com.smarttrip.booking.repository;

import com.smarttrip.booking.entity.OutboxEvent;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.List;

public interface OutboxEventRepository extends JpaRepository<OutboxEvent, Long> {

    /**
     * Claim up to {@code limit} pending rows that are due, oldest first. The row locks are held until the
     * caller's transaction ends; SKIP LOCKED lets several booking-service replicas relay in parallel
     * without ever picking the same row.
     */
    @Query(value = """
            SELECT * FROM outbox_events
            WHERE published_at IS NULL AND next_attempt_at <= :now
            ORDER BY next_attempt_at, id
            LIMIT :limit
            FOR UPDATE SKIP LOCKED""", nativeQuery = true)
    List<OutboxEvent> lockNextBatch(@Param("now") Instant now, @Param("limit") int limit);

    @Query("select new com.smarttrip.booking.repository.OutboxBacklog(count(e), min(e.createdAt)) "
            + "from OutboxEvent e where e.publishedAt is null")
    OutboxBacklog backlog();

    @Modifying
    @Query("delete from OutboxEvent e where e.publishedAt < :cutoff")
    int deletePublishedBefore(@Param("cutoff") Instant cutoff);
}
