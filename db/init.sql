-- =============================================================================
-- SmartTrip AI - booking_db schema + seed data (owned by booking-service)
--
-- docker compose / k8s: run by db/00-create-databases.sh into booking_db as
-- booking_user, after the isolated databases and roles have been created.
-- Testcontainers (BookingFlowIT) runs it directly into the test database.
--
-- Database-per-service: ai-service owns ai_db (pgvector document_chunks,
-- processed_events) and creates those tables itself at startup. It has no
-- credentials for booking_db; the AI briefing comes back as a booking.briefed
-- event that booking-service writes into bookings.ai_briefing.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Hotel catalogue
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS hotels (
    id                SERIAL PRIMARY KEY,
    name              TEXT          NOT NULL,
    city              TEXT          NOT NULL,
    stars             INT           NOT NULL CHECK (stars BETWEEN 1 AND 5),
    price_per_night   DECIMAL(10,2) NOT NULL CHECK (price_per_night > 0),
    free_cancellation BOOLEAN       NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_hotels_city_price ON hotels (city, price_per_night);

-- -----------------------------------------------------------------------------
-- Wallets (no auth: demo user_id = 1 is pre-seeded)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_wallets (
    user_id   INT PRIMARY KEY,
    full_name TEXT          NOT NULL,
    balance   DECIMAL(10,2) NOT NULL CHECK (balance >= 0)
);

-- -----------------------------------------------------------------------------
-- Bookings. booking_ref is the public idempotency/correlation key carried in
-- BookingConfirmedEvent; ai_briefing is filled asynchronously by ai-service
-- after it consumes booking.confirmed from RabbitMQ.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bookings (
    id          SERIAL PRIMARY KEY,
    booking_ref UUID          NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    user_id     INT           NOT NULL REFERENCES user_wallets (user_id),
    hotel_id    INT           NOT NULL REFERENCES hotels (id),
    nights      INT           NOT NULL CHECK (nights > 0),
    total_cost  DECIMAL(10,2) NOT NULL CHECK (total_cost >= 0),
    status      TEXT          NOT NULL DEFAULT 'CONFIRMED',
    ai_briefing TEXT,
    created_at  TIMESTAMP     DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bookings_user_id ON bookings (user_id, created_at DESC);

-- =============================================================================
-- Seed data
-- =============================================================================

-- 8 hotels: 2 per city, 3/4/5 stars, mixed refundable policy, 140-420 TND/night.
INSERT INTO hotels (name, city, stars, price_per_night, free_cancellation) VALUES
    ('Dar El Medina Boutique Hotel',   'Tunis',    4, 260.00, TRUE),
    ('Hotel Carthage Avenue',          'Tunis',    3, 145.00, FALSE),
    ('Yasmine Beach Resort & Spa',     'Hammamet', 5, 395.00, TRUE),
    ('Les Orangers Garden Hotel',      'Hammamet', 3, 160.00, TRUE),
    ('Sousse Pearl Marina Hotel',      'Sousse',   4, 230.00, FALSE),
    ('El Kantaoui Palace & Thalasso',  'Sousse',   5, 340.00, TRUE),
    ('Djerba Lagoon Resort',           'Djerba',   5, 420.00, FALSE),
    ('Houmt Souk Riad',                'Djerba',   4, 190.00, TRUE);

-- Demo user
INSERT INTO user_wallets (user_id, full_name, balance) VALUES
    (1, 'Ahmed Ben Ali', 1500.00)
ON CONFLICT (user_id) DO NOTHING;
