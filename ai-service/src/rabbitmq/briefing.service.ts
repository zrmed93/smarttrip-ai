import { Inject, Injectable, Logger } from '@nestjs/common';
import type pg from 'pg';
import { z } from 'zod';
import { withRetry } from '../common/retry.js';
import { PG_POOL } from '../database/database.module.js';
import { LLM_PROVIDER, type LLMProviderStrategy } from '../llm/llm-provider.strategy.js';

/** Contract of booking-service BookingConfirmedEvent (Jackson JSON). */
export const bookingConfirmedEventSchema = z.object({
  eventId: z.uuid(),
  bookingRef: z.uuid(),
  hotelName: z.string().nullish(),
  city: z.string().nullish(),
  nights: z.number().int().positive().nullish(),
});
export type BookingConfirmedEvent = z.infer<typeof bookingConfirmedEventSchema>;

export type BriefingOutcome = 'updated' | 'already-briefed';

/** Permanent failure: retrying or redelivering cannot help, so the message goes to the DLQ. */
export class BookingNotFoundError extends Error {}

interface BookingRow {
  id: number;
  nights: number;
  total_cost: number;
  ai_briefing: string | null;
  created_at: Date | null;
  hotel_name: string;
  city: string;
  stars: number;
  free_cancellation: boolean;
  full_name: string | null;
}

@Injectable()
export class BriefingService {
  private readonly logger = new Logger(BriefingService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LLM_PROVIDER) private readonly llm: LLMProviderStrategy,
  ) {}

  /**
   * Idempotent handler: a booking is briefed at most once, whatever the number of deliveries.
   *  1. skip when bookings.ai_briefing IS NOT NULL (duplicate / redelivered event)
   *  2. generate the briefing (3 attempts, exponential backoff)
   *  3. UPDATE ... WHERE ai_briefing IS NULL, so concurrent duplicates cannot overwrite each other
   */
  async process(event: BookingConfirmedEvent): Promise<BriefingOutcome> {
    const booking = await this.loadBooking(event.bookingRef);
    if (!booking) throw new BookingNotFoundError(`Booking ${event.bookingRef} not found`);
    if (booking.ai_briefing !== null) return 'already-briefed';

    const briefing = await withRetry(() => this.llm.generateText(this.buildPrompt(booking)), {
      maxAttempts: 3,
      baseDelayMs: 1000,
      onRetry: (err, attempt, delay) =>
        this.logger.warn(
          `Briefing generation for ${event.bookingRef} failed (attempt ${attempt}): ${err instanceof Error ? err.message : err}; retrying in ${delay}ms`,
        ),
    });
    if (!briefing.trim()) throw new Error('LLM returned an empty briefing');

    const { rowCount } = await this.pool.query(
      'UPDATE bookings SET ai_briefing = $1 WHERE booking_ref = $2 AND ai_briefing IS NULL',
      [briefing, event.bookingRef],
    );
    return rowCount === 1 ? 'updated' : 'already-briefed';
  }

  private async loadBooking(bookingRef: string): Promise<BookingRow | undefined> {
    const { rows } = await this.pool.query<BookingRow>(
      `SELECT b.id, b.nights, b.total_cost, b.ai_briefing, b.created_at,
              h.name AS hotel_name, h.city, h.stars, h.free_cancellation,
              w.full_name
         FROM bookings b
         JOIN hotels h ON h.id = b.hotel_id
         LEFT JOIN user_wallets w ON w.user_id = b.user_id
        WHERE b.booking_ref = $1`,
      [bookingRef],
    );
    return rows[0];
  }

  private buildPrompt(b: BookingRow) {
    const month = (b.created_at ?? new Date()).toLocaleString('en-US', { month: 'long' });
    const traveller = b.full_name ?? 'the traveller';
    return {
      instructions: [
        'You are SmartTrip AI, a warm, practical local travel concierge for Tunisia.',
        'Write a personalised pre-trip briefing in GitHub-flavoured markdown, at most 220 words, with these sections:',
        '"### Packing list" (6-8 bullets tailored to the city, season and trip length),',
        '"### Local tips" (4-5 bullets: getting around, money/cash in TND, etiquette, safety, must-try food),',
        '"### Useful phrases" (3 Tunisian Arabic/French phrases with meaning).',
        'Address the traveller by first name in a one-line greeting. No preamble, no closing remarks.',
      ].join('\n'),
      prompt: [
        `Briefing for ${traveller}: ${b.nights} night(s) at ${b.hotel_name} (${b.stars}-star) in ${b.city}, Tunisia.`,
        `Travel month: ${month}. Total paid: ${b.total_cost} TND.`,
        `Free cancellation: ${b.free_cancellation ? 'yes' : 'no (non-refundable, so remind them gently)'}.`,
      ].join('\n'),
    };
  }
}
