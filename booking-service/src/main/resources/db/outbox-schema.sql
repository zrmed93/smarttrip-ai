-- Transactional Outbox (booking_db). Integration events are inserted in the SAME transaction
-- as the business change (wallet debit + booking insert); OutboxRelay publishes pending rows
-- to RabbitMQ, waits for the publisher confirm, then sets published_at.
--
-- Idempotent on purpose: db/init.sql only runs on an empty Postgres volume, so booking-service
-- also applies this file at every startup (spring.sql.init) to upgrade existing databases.
-- db/init.sql carries an identical copy (checked by OutboxSchemaDriftTest).
CREATE TABLE IF NOT EXISTS outbox_events (
    id              BIGSERIAL   PRIMARY KEY,
    event_id        UUID        NOT NULL UNIQUE,
    event_type      TEXT        NOT NULL,
    routing_key     TEXT        NOT NULL,
    aggregate_ref   TEXT        NOT NULL,
    payload         JSONB       NOT NULL,
    headers         JSONB       NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at    TIMESTAMPTZ,
    attempts        INT         NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error      TEXT
);

-- The relay only ever scans pending rows that are due: keep that index tiny.
CREATE INDEX IF NOT EXISTS idx_outbox_events_pending
    ON outbox_events (next_attempt_at, id) WHERE published_at IS NULL;

-- Retention cleanup of published rows.
CREATE INDEX IF NOT EXISTS idx_outbox_events_published_at
    ON outbox_events (published_at) WHERE published_at IS NOT NULL;
