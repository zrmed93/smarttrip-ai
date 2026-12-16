import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { withRetry } from '../common/retry.js';
import { PG_POOL } from '../database/database.module.js';
import { once } from '../vector-store/vector-store.js';

/**
 * Inbox-style de-duplication table in ai_db (owned by ai-service, created on first use):
 * a consumed eventId is recorded once its side effects are done, so a redelivered event is skipped
 * without calling the LLM again.
 */
@Injectable()
export class ProcessedEventsStore {
  private readonly init: () => Promise<void>;

  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {
    this.init = once(() =>
      withRetry(
        async () => {
          await this.pool.query(`
            CREATE TABLE IF NOT EXISTS processed_events (
              event_id     UUID PRIMARY KEY,
              event_type   TEXT NOT NULL,
              business_ref TEXT,
              processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`);
        },
        { maxAttempts: 3, baseDelayMs: 500 },
      ),
    );
  }

  async isProcessed(eventId: string): Promise<boolean> {
    await this.init();
    const { rowCount } = await this.pool.query('SELECT 1 FROM processed_events WHERE event_id = $1', [eventId]);
    return (rowCount ?? 0) > 0;
  }

  /** @returns false when the event was already recorded (concurrent duplicate). */
  async markProcessed(eventId: string, eventType: string, businessRef: string): Promise<boolean> {
    await this.init();
    const { rowCount } = await this.pool.query(
      `INSERT INTO processed_events (event_id, event_type, business_ref) VALUES ($1, $2, $3)
       ON CONFLICT (event_id) DO NOTHING`,
      [eventId, eventType, businessRef],
    );
    return rowCount === 1;
  }
}
