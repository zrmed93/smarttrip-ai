package com.smarttrip.booking.repository;

import java.time.Instant;

/** Unpublished outbox rows: how many, and when the oldest one was recorded (null when there are none). */
public record OutboxBacklog(Long pending, Instant oldestCreatedAt) {
}
