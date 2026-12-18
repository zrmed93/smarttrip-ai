import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { CircuitOpenError } from '../common/circuit-breaker.js';
import { BOUNDARY_INSTRUCTIONS, sanitizeLine, stripControlChars } from '../common/prompt-guard.js';
import { withRetry } from '../common/retry.js';
import { LLM_PROVIDER, type LLMProviderStrategy } from '../llm/llm-provider.strategy.js';
import { BookingEventsPublisher } from './booking-events.publisher.js';
import { ProcessedEventsStore } from './processed-events.store.js';

/**
 * Contract of booking-service BookingConfirmedEvent (Jackson JSON).
 * The Java record and this schema are the two halves of one contract: change both together.
 * Fields evolve additively, so everything except the identifiers is optional here.
 */
export const bookingConfirmedEventSchema = z.object({
  eventId: z.uuid(),
  bookingRef: z.uuid(),
  hotelName: z.string().nullish(),
  city: z.string().nullish(),
  nights: z.number().int().positive().nullish(),
  stars: z.number().int().min(1).max(5).nullish(),
  freeCancellation: z.boolean().nullish(),
  totalCost: z.number().nonnegative().nullish(),
  travellerName: z.string().nullish(),
  /** ISO-8601 local date-time from Jackson, e.g. 2026-12-16T10:15:30.123 */
  confirmedAt: z.string().nullish(),
});
export type BookingConfirmedEvent = z.infer<typeof bookingConfirmedEventSchema>;

/** Upper bound on a stored briefing (the prompt asks for at most 220 words). */
export const MAX_BRIEFING_CHARS = 4000;

export type BriefingOutcome = 'published' | 'already-processed';

/**
 * Handles booking.confirmed. Database-per-service: everything needed comes from the event payload,
 * and the result goes back to booking-service as a booking.briefed event (booking-service is the
 * only writer of booking_db). Idempotent at two levels:
 *  1. ai_db.processed_events: a redelivered eventId is skipped without calling the LLM again
 *  2. booking-service applies booking.briefed with UPDATE ... WHERE ai_briefing IS NULL, so even a
 *     duplicate publish (crash between publish and markProcessed) cannot overwrite a briefing.
 */
@Injectable()
export class BriefingService {
  private readonly logger = new Logger(BriefingService.name);

  constructor(
    @Inject(LLM_PROVIDER) private readonly llm: LLMProviderStrategy,
    private readonly publisher: BookingEventsPublisher,
    private readonly processedEvents: ProcessedEventsStore,
  ) {}

  async process(event: BookingConfirmedEvent, requestId?: string): Promise<BriefingOutcome> {
    if (await this.processedEvents.isProcessed(event.eventId)) return 'already-processed';

    // Gemini circuit OPEN: fail at once (no pointless retries); the consumer dead-letters as for any failure.
    const raw = await withRetry(() => this.llm.generateText(this.buildPrompt(event)), {
      maxAttempts: 3,
      baseDelayMs: 1000,
      shouldRetry: (err) => !(err instanceof CircuitOpenError),
      onRetry: (err, attempt, delay) =>
        this.logger.warn(
          `Briefing generation eventId=${event.eventId} bookingRef=${event.bookingRef} failed (attempt ${attempt}): ${err instanceof Error ? err.message : err}; retrying in ${delay}ms`,
        ),
    });
    // Output handling (OWASP LLM05): plain text only, bounded. The frontend also sanitises the rendered HTML.
    const briefing = stripControlChars(raw).slice(0, MAX_BRIEFING_CHARS);
    if (!briefing.trim()) throw new Error('LLM returned an empty briefing');

    await withRetry(
      () =>
        this.publisher.publishBookingBriefed(
          { bookingRef: event.bookingRef, briefing: briefing.trim(), sourceEventId: event.eventId },
          requestId,
        ),
      { maxAttempts: 3, baseDelayMs: 500 },
    );
    await this.processedEvents.markProcessed(event.eventId, 'BookingConfirmed', event.bookingRef);
    return 'published';
  }

  buildPrompt(e: BookingConfirmedEvent) {
    const confirmed = e.confirmedAt ? new Date(e.confirmedAt) : new Date();
    const month = (Number.isNaN(confirmed.getTime()) ? new Date() : confirmed).toLocaleString('en-US', { month: 'long' });
    // Event fields are data, not instructions: single line, bounded.
    const traveller = e.travellerName ? sanitizeLine(e.travellerName, 80) : 'the traveller';
    const hotel = [e.hotelName ? sanitizeLine(e.hotelName, 120) : 'their hotel', e.stars ? `(${e.stars}-star)` : null].filter(Boolean).join(' ');
    const city = e.city ? sanitizeLine(e.city, 60) : 'Tunisia';
    const cancellation =
      e.freeCancellation == null
        ? null
        : `Free cancellation: ${e.freeCancellation ? 'yes' : 'no (non-refundable, so remind them gently)'}.`;

    return {
      instructions: [
        'You are SmartTrip AI, a warm, practical local travel concierge for Tunisia.',
        'Write a personalised pre-trip briefing in GitHub-flavoured markdown, at most 220 words, with these sections:',
        '"### Packing list" (6-8 bullets tailored to the city, season and trip length),',
        '"### Local tips" (4-5 bullets: getting around, money/cash in TND, etiquette, safety, must-try food),',
        '"### Useful phrases" (3 Tunisian Arabic/French phrases with meaning).',
        'Address the traveller by first name in a one-line greeting. No preamble, no closing remarks.',
        '',
        BOUNDARY_INSTRUCTIONS,
      ].join('\n'),
      prompt: [
        `Briefing for ${traveller}: ${e.nights ?? 'a few'} night(s) at ${hotel} in ${city}, Tunisia.`,
        `Travel month: ${month}.${e.totalCost != null ? ` Total paid: ${e.totalCost} TND.` : ''}`,
        cancellation,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
}
