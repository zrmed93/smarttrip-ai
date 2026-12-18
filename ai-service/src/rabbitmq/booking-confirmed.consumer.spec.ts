import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import type { ConsumeMessage } from 'amqplib';
import { CircuitOpenError } from '../common/circuit-breaker.js';
import { currentRequestId } from '../common/request-context.js';
import { loadConfig } from '../config/app-config.js';
import type { LLMProviderStrategy } from '../llm/llm-provider.strategy.js';
import { MetricsService } from '../metrics/metrics.service.js';
import type { AmqpConnection } from './amqp-connection.service.js';
import { BookingConfirmedConsumer } from './booking-confirmed.consumer.js';
import type { BookingEventsPublisher } from './booking-events.publisher.js';
import { BriefingService } from './briefing.service.js';
import type { ProcessedEventsStore } from './processed-events.store.js';

/** In-memory fakes for the LLM, the publisher, ai_db.processed_events and the AMQP channel. */
class Harness {
  readonly processed = new Set<string>();
  readonly published: Array<{ bookingRef: string; briefing: string; sourceEventId?: string | null }> = [];
  readonly publishedRequestIds: Array<string | undefined> = [];
  readonly acks: ConsumeMessage[] = [];
  readonly nacks: Array<{ msg: ConsumeMessage; allUpTo?: boolean; requeue?: boolean }> = [];
  llmCalls = 0;
  llmFailures = 0;
  publishFailures = 0;
  llmError: Error | undefined;
  /** currentRequestId() seen inside the LLM call (log lines there carry it). */
  requestIdInLlm: string | undefined;

  readonly llm = {
    name: 'fake',
    generateText: async () => {
      this.llmCalls++;
      this.requestIdInLlm = currentRequestId();
      if (this.llmError) throw this.llmError;
      if (this.llmFailures-- > 0) throw new Error('LLM unavailable');
      return '### Packing list\n- Sunscreen';
    },
  } as unknown as LLMProviderStrategy;

  readonly publisher = {
    publishBookingBriefed: async (data: { bookingRef: string; briefing: string; sourceEventId?: string | null }, requestId?: string) => {
      if (this.publishFailures-- > 0) throw new Error('broker down');
      this.published.push(data);
      this.publishedRequestIds.push(requestId);
      return { eventId: randomUUID(), ...data };
    },
  } as unknown as BookingEventsPublisher;

  readonly store = {
    isProcessed: async (id: string) => this.processed.has(id),
    markProcessed: async (id: string) => {
      const fresh = !this.processed.has(id);
      this.processed.add(id);
      return fresh;
    },
  } as unknown as ProcessedEventsStore;

  readonly channel = {
    ack: (msg: ConsumeMessage) => void this.acks.push(msg),
    nack: (msg: ConsumeMessage, allUpTo?: boolean, requeue?: boolean) => void this.nacks.push({ msg, allUpTo, requeue }),
  };

  readonly consumer: BookingConfirmedConsumer;
  readonly metrics = new MetricsService();

  constructor() {
    const config = loadConfig({});
    const amqp = { register: () => undefined } as unknown as AmqpConnection;
    const briefing = new BriefingService(this.llm, this.publisher, this.store);
    this.consumer = new BookingConfirmedConsumer(config, briefing, amqp, this.metrics);
  }

  deliver(body: unknown, headers: Record<string, unknown> = {}): Promise<void> {
    const content = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const msg = { content, fields: {}, properties: { messageId: 'm-1', headers } } as unknown as ConsumeMessage;
    return this.consumer.onMessage(this.channel, msg);
  }

  /** smarttrip_events_consumed_total{event="booking.confirmed"} by outcome. */
  async consumed(): Promise<Record<string, number>> {
    const metric = await this.metrics.registry.getSingleMetric('smarttrip_events_consumed_total')!.get();
    return Object.fromEntries(metric.values.map((v) => [String(v.labels['outcome']), v.value]));
  }
}

const validEvent = () => ({
  eventId: randomUUID(),
  bookingRef: randomUUID(),
  hotelName: 'Les Orangers Garden Hotel',
  city: 'Hammamet',
  nights: 3,
  stars: 3,
  freeCancellation: true,
  totalCost: 480.0,
  travellerName: 'Ahmed Ben Ali',
  confirmedAt: '2026-12-16T10:15:30.123',
});

describe('BookingConfirmedConsumer + BriefingService', () => {
  let h: Harness;
  beforeEach(() => {
    h = new Harness();
  });

  it('happy path: generates the briefing, publishes booking.briefed, records the eventId and acks', async () => {
    const event = validEvent();
    await h.deliver(event);

    assert.equal(h.llmCalls, 1);
    assert.deepEqual(h.published, [
      { bookingRef: event.bookingRef, briefing: '### Packing list\n- Sunscreen', sourceEventId: event.eventId },
    ]);
    assert.ok(h.processed.has(event.eventId));
    assert.equal(h.acks.length, 1);
    assert.equal(h.nacks.length, 0);
  });

  it('accepts the original (pre-extension) payload: new fields are optional', async () => {
    await h.deliver({ eventId: randomUUID(), bookingRef: randomUUID(), hotelName: 'X', city: 'Tunis', nights: 1 });
    assert.equal(h.published.length, 1);
    assert.equal(h.acks.length, 1);
  });

  it('duplicate delivery: acks without calling the LLM or publishing again', async () => {
    const event = validEvent();
    await h.deliver(event);
    await h.deliver(event);

    assert.equal(h.llmCalls, 1);
    assert.equal(h.published.length, 1);
    assert.equal(h.acks.length, 2);
    assert.equal(h.nacks.length, 0);
  });

  it('schema-invalid payload is dead-lettered (nack, requeue=false) without processing', async () => {
    await h.deliver({ eventId: 'not-a-uuid', city: 'Tunis' });

    assert.equal(h.llmCalls, 0);
    assert.equal(h.acks.length, 0);
    assert.deepEqual(
      h.nacks.map((n) => [n.allUpTo, n.requeue]),
      [[false, false]],
    );
  });

  it('malformed JSON is dead-lettered without processing', async () => {
    await h.deliver('{not json');

    assert.equal(h.llmCalls, 0);
    assert.equal(h.nacks.length, 1);
    assert.equal(h.nacks[0]!.requeue, false);
  });

  it('transient publish failure is retried in-process, then succeeds', async () => {
    h.publishFailures = 1;
    await h.deliver(validEvent());

    assert.equal(h.published.length, 1);
    assert.equal(h.acks.length, 1);
  });

  it('Gemini circuit open: no retries, dead-lettered (requeue=false) and not marked processed', async () => {
    h.llmError = new CircuitOpenError('gemini', 30_000);
    const event = validEvent();
    await h.deliver(event);

    assert.equal(h.llmCalls, 1);
    assert.equal(h.published.length, 0);
    assert.equal(h.processed.has(event.eventId), false);
    assert.deepEqual(
      h.nacks.map((n) => n.requeue),
      [false],
    );
  });

  it('permanent publish failure after 3 attempts is dead-lettered and not marked processed', async () => {
    h.publishFailures = 3;
    const event = validEvent();
    await h.deliver(event);

    assert.equal(h.published.length, 0);
    assert.equal(h.processed.has(event.eventId), false);
    assert.equal(h.acks.length, 0);
    assert.equal(h.nacks.length, 1);
    assert.equal(h.nacks[0]!.requeue, false);
  });
});

describe('BookingConfirmedConsumer observability', () => {
  let h: Harness;
  beforeEach(() => {
    h = new Harness();
  });

  it('counts processed, duplicate and malformed deliveries', async () => {
    const event = validEvent();
    await h.deliver(event);
    await h.deliver(event);
    await h.deliver('{not json');
    await h.deliver({ eventId: 'not-a-uuid' });

    assert.deepEqual(await h.consumed(), { processed: 1, duplicate: 1, malformed: 2 });
  });

  it('counts a dead-lettered processing failure as failed', async () => {
    h.llmError = new CircuitOpenError('gemini', 30_000);
    await h.deliver(validEvent());

    assert.deepEqual(await h.consumed(), { failed: 1 });
  });

  it('processes the message inside its x-request-id and forwards it on booking.briefed', async () => {
    await h.deliver(validEvent(), { 'x-request-id': 'req-123' });

    assert.equal(h.requestIdInLlm, 'req-123');
    assert.deepEqual(h.publishedRequestIds, ['req-123']);
    assert.equal(currentRequestId(), undefined); // the context does not leak past the message
  });

  it('drops an unsafe x-request-id (log/header injection) instead of propagating it', async () => {
    await h.deliver(validEvent(), { 'x-request-id': 'evil\nFAKE LOG LINE' });

    assert.equal(h.requestIdInLlm, undefined);
    assert.deepEqual(h.publishedRequestIds, [undefined]);
    assert.equal(h.acks.length, 1);
  });
});

describe('BriefingService.buildPrompt', () => {
  it('uses the event payload only (no booking_db access)', () => {
    const h = new Harness();
    const service = new BriefingService(h.llm, h.publisher, h.store);
    const { prompt } = service.buildPrompt({ ...validEvent(), freeCancellation: false });

    assert.match(prompt, /Ahmed Ben Ali: 3 night\(s\) at Les Orangers Garden Hotel \(3-star\) in Hammamet/);
    assert.match(prompt, /Travel month: December\. Total paid: 480 TND\./);
    assert.match(prompt, /non-refundable/);
  });
});
