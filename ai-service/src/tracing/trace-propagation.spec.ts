import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { SpanKind, SpanStatusCode, context, trace } from '@opentelemetry/api';
import { RPCType, getRPCMetadata, setRPCMetadata } from '@opentelemetry/core';
import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import type { ConsumeMessage } from 'amqplib';
import type { NextFunction, Request, Response } from 'express';
import { CircuitBreakerRegistry } from '../common/circuit-breaker.registry.js';
import { RequestAwareLogger } from '../common/request-aware.logger.js';
import { runWithRequestId } from '../common/request-context.js';
import { loadConfig } from '../config/app-config.js';
import { BookingClientService } from '../booking-client/booking-client.service.js';
import type { LLMProviderStrategy } from '../llm/llm-provider.strategy.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { AmqpConnection } from '../rabbitmq/amqp-connection.service.js';
import { BookingConfirmedConsumer } from '../rabbitmq/booking-confirmed.consumer.js';
import { BookingEventsPublisher } from '../rabbitmq/booking-events.publisher.js';
import { BriefingService } from '../rabbitmq/briefing.service.js';
import type { ProcessedEventsStore } from '../rabbitmq/processed-events.store.js';
import { UPSTREAM, allSpanText, installTestTracing, spanNamed } from '../testing/tracing.js';
import { httpTracingMiddleware } from './http-tracing.js';
import { currentTraceId } from './spans.js';

const TRAVELLER = 'Ahmed Ben Ali';
const BRIEFING = '### Packing list\n- Sunscreen for Djerba';
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-0[01]$/;

/** One published AMQP message, as the fake confirm channel received it. */
interface Sent {
  routingKey: string;
  headers: Record<string, unknown>;
}

/**
 * booking.confirmed -> consumer -> BriefingService -> BookingEventsPublisher -> AmqpConnection.publish,
 * with only the edges faked: the LLM, ai_db.processed_events and the broker's confirm channel.
 */
class Pipeline {
  readonly config = loadConfig({});
  readonly sent: Sent[] = [];
  readonly acks: ConsumeMessage[] = [];
  readonly nacks: ConsumeMessage[] = [];
  readonly processed = new Set<string>();
  traceIdInLlm: string | undefined;
  nackPublish = false;

  readonly amqp = new AmqpConnection(this.config);
  readonly consumer: BookingConfirmedConsumer;

  constructor() {
    // The connected confirm channel AmqpConnection would hold; acks (or nacks) every publish at once.
    (this.amqp as unknown as { confirmChannel: unknown }).confirmChannel = {
      publish: (_exchange: string, routingKey: string, _body: Buffer, options: { headers: Record<string, unknown> }, cb: (err: unknown) => void) => {
        this.sent.push({ routingKey, headers: options.headers });
        cb(this.nackPublish ? new Error('nack') : null);
        return true;
      },
    };
    const llm = {
      name: 'fake',
      generateText: async () => {
        this.traceIdInLlm = currentTraceId();
        return BRIEFING;
      },
    } as unknown as LLMProviderStrategy;
    const store = {
      isProcessed: async (id: string) => this.processed.has(id),
      markProcessed: async (id: string) => this.processed.add(id),
    } as unknown as ProcessedEventsStore;
    const metrics = new MetricsService();
    const publisher = new BookingEventsPublisher(this.config, this.amqp, metrics);
    this.consumer = new BookingConfirmedConsumer(this.config, new BriefingService(llm, publisher, store), this.amqp, metrics);
  }

  deliver(body: unknown, headers: Record<string, unknown> = {}): Promise<void> {
    const content = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const msg = { content, fields: {}, properties: { messageId: randomUUID(), headers } } as unknown as ConsumeMessage;
    const channel = { ack: (m: ConsumeMessage) => void this.acks.push(m), nack: (m: ConsumeMessage) => void this.nacks.push(m) };
    return this.consumer.onMessage(channel, msg);
  }
}

const bookingConfirmed = () => ({
  eventId: randomUUID(),
  bookingRef: randomUUID(),
  hotelName: 'Radisson Blu Palace Djerba',
  city: 'Djerba',
  nights: 2,
  travellerName: TRAVELLER,
});

describe('trace propagation over RabbitMQ (booking.confirmed -> booking.briefed)', () => {
  let spans: InMemorySpanExporter;
  let p: Pipeline;
  beforeEach(() => {
    spans = installTestTracing();
    p = new Pipeline();
  });

  it('continues the traceparent from booking-service and hands it on to booking.briefed', async () => {
    const event = bookingConfirmed();
    await p.deliver(event, { traceparent: UPSTREAM.traceparent, 'x-request-id': 'req-42' });

    const finished = spans.getFinishedSpans();
    const consume = spanNamed(finished, 'process booking.confirmed');
    const publish = spanNamed(finished, 'publish booking.briefed');

    // One trace across both services: the consumer is a child of the relay's PRODUCER span.
    assert.equal(consume.kind, SpanKind.CONSUMER);
    assert.equal(consume.spanContext().traceId, UPSTREAM.traceId);
    assert.equal(consume.parentSpanContext?.spanId, UPSTREAM.spanId);
    assert.equal(p.traceIdInLlm, UPSTREAM.traceId);
    // booking.briefed is published inside the same trace, and its header names the PRODUCER span.
    assert.equal(publish.kind, SpanKind.PRODUCER);
    assert.equal(publish.parentSpanContext?.spanId, consume.spanContext().spanId);
    const [, traceId, spanId] = String(p.sent[0]!.headers['traceparent']).match(TRACEPARENT) ?? [];
    assert.equal(traceId, UPSTREAM.traceId);
    assert.equal(spanId, publish.spanContext().spanId);
    // Correlation headers still travel next to it.
    assert.equal(p.sent[0]!.headers['x-request-id'], 'req-42');
    assert.equal(p.sent[0]!.headers['eventType'], 'BookingBriefed');

    assert.equal(consume.attributes['smarttrip.outcome'], 'processed');
    assert.equal(consume.attributes['smarttrip.event_id'], event.eventId);
    assert.equal(consume.attributes['smarttrip.booking_ref'], event.bookingRef);
    assert.equal(consume.attributes['smarttrip.request_id'], 'req-42');
    assert.equal(consume.attributes['messaging.destination.name'], 'smarttrip.booking.confirmed');
    assert.equal(publish.attributes['messaging.rabbitmq.destination.routing_key'], 'booking.briefed');
  });

  it('spans never contain the payload: no traveller name, hotel, city or generated briefing', async () => {
    await p.deliver(bookingConfirmed(), { traceparent: UPSTREAM.traceparent });
    const text = allSpanText(spans.getFinishedSpans());
    for (const leaked of [TRAVELLER, 'Radisson', 'Djerba', 'Sunscreen']) assert.ok(!text.includes(leaked), `span data contains "${leaked}"`);
  });

  it('a message without traceparent starts a new trace', async () => {
    await p.deliver(bookingConfirmed());
    const consume = spanNamed(spans.getFinishedSpans(), 'process booking.confirmed');
    assert.equal(consume.parentSpanContext, undefined);
    assert.notEqual(consume.spanContext().traceId, UPSTREAM.traceId);
  });

  it('duplicate delivery: a second span with outcome "duplicate" and no new publish', async () => {
    const event = bookingConfirmed();
    await p.deliver(event, { traceparent: UPSTREAM.traceparent });
    spans.reset();
    await p.deliver(event, { traceparent: UPSTREAM.traceparent });

    const consume = spanNamed(spans.getFinishedSpans(), 'process booking.confirmed');
    assert.equal(consume.attributes['smarttrip.outcome'], 'duplicate');
    assert.equal(consume.status.code, SpanStatusCode.UNSET);
    assert.equal(p.sent.length, 1);
  });

  it('malformed / invalid messages: ERROR span with error.type and no message text, then dead-lettered', async () => {
    await p.deliver(`{"travellerName":"${TRAVELLER}"`, { traceparent: UPSTREAM.traceparent });
    await p.deliver({ eventId: 'not-a-uuid', travellerName: TRAVELLER }, { traceparent: UPSTREAM.traceparent });

    const consumed = spans.getFinishedSpans().filter((s) => s.name === 'process booking.confirmed');
    assert.deepEqual(
      consumed.map((s) => [s.attributes['smarttrip.outcome'], s.attributes['error.type'], s.status]),
      [
        ['malformed', 'MalformedJson', { code: SpanStatusCode.ERROR }],
        ['malformed', 'InvalidEvent', { code: SpanStatusCode.ERROR }],
      ],
    );
    assert.equal(p.nacks.length, 2);
    assert.ok(!allSpanText(consumed).includes(TRAVELLER));
  });

  it('a broker nack fails the PRODUCER span; the consumer span records "failed"', async () => {
    p.nackPublish = true;
    await p.deliver(bookingConfirmed(), { traceparent: UPSTREAM.traceparent });

    const finished = spans.getFinishedSpans();
    const publishes = finished.filter((s) => s.name === 'publish booking.briefed');
    assert.equal(publishes.length, 3); // withRetry: 3 attempts, each its own span
    assert.ok(publishes.every((s) => s.status.code === SpanStatusCode.ERROR && s.attributes['error.type'] === 'Error'));
    const consume = spanNamed(finished, 'process booking.confirmed');
    assert.equal(consume.attributes['smarttrip.outcome'], 'failed');
    assert.equal(consume.status.code, SpanStatusCode.ERROR);
    assert.equal(p.nacks.length, 1);
  });
});

describe('trace propagation over HTTP (ai-service -> booking-service)', () => {
  const config = loadConfig({});
  const realFetch = globalThis.fetch;
  let spans: InMemorySpanExporter;
  let registry: CircuitBreakerRegistry;
  let client: BookingClientService;
  let sentHeaders: Array<Record<string, string>>;
  let statuses: number[];

  beforeEach(() => {
    spans = installTestTracing();
    sentHeaders = [];
    statuses = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sentHeaders.push({ ...(init?.headers as Record<string, string>) });
      const status = statuses.shift() ?? 200;
      return new Response(status === 200 ? '[]' : 'down', { status });
    }) as typeof fetch;
    registry = new CircuitBreakerRegistry();
    client = new BookingClientService(config, registry, new MetricsService());
    client.retryPolicy.baseDelayMs = 1;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    registry.onModuleDestroy();
  });

  it('a tool call is a CLIENT span named by route template whose traceparent is forwarded', async () => {
    await trace.getTracer('test').startActiveSpan('chat gemini-3.5-flash', async (parent) => {
      await runWithRequestId('req-7', () => client.searchHotels({ city: 'Djerba', maxPrice: 300 }));
      parent.end();
    });

    const finished = spans.getFinishedSpans();
    const call = spanNamed(finished, 'GET /api/core/hotels');
    const parent = spanNamed(finished, 'chat gemini-3.5-flash');
    assert.equal(call.kind, SpanKind.CLIENT);
    assert.equal(call.parentSpanContext?.spanId, parent.spanContext().spanId);
    assert.equal(call.attributes['http.response.status_code'], 200);
    assert.equal(call.attributes['url.template'], '/api/core/hotels');

    const [, traceId, spanId] = sentHeaders[0]!['traceparent']!.match(TRACEPARENT) ?? [];
    assert.equal(traceId, parent.spanContext().traceId);
    assert.equal(spanId, call.spanContext().spanId);
    assert.equal(sentHeaders[0]!['X-Request-Id'], 'req-7');
    // The model-chosen tool arguments (query string) are not span data.
    assert.ok(!allSpanText(finished).includes('Djerba'));
  });

  it('retries are events on one span; the final failure is an ERROR with the HTTP status', async () => {
    statuses = [503, 503, 503];
    await assert.rejects(client.getWallet(1));

    const call = spanNamed(spans.getFinishedSpans(), 'GET /api/core/wallets/{userId}');
    assert.deepEqual(call.events.map((e) => [e.name, e.attributes?.['attempt']]), [
      ['retry', 1],
      ['retry', 2],
    ]);
    assert.equal(call.status.code, SpanStatusCode.ERROR);
    assert.equal(call.attributes['error.type'], 'HttpError');
    assert.equal(call.attributes['http.response.status_code'], 503);
    assert.equal(call.status.message, undefined);
    // Each attempt carried the same traceparent (the same parent span on booking-service's side).
    assert.equal(new Set(sentHeaders.map((h) => h['traceparent'])).size, 1);
  });
});

describe('inbound HTTP span enrichment', () => {
  it('tags the SERVER span with the request id and hands the route template to the http instrumentation', () => {
    const spans = installTestTracing();
    const server = trace.getTracer('test').startSpan('POST', { kind: SpanKind.SERVER });
    const ctx = setRPCMetadata(trace.setSpan(context.active(), server), { type: RPCType.HTTP, span: server });
    const listeners: Record<string, () => void> = {};
    const req = { baseUrl: '/api/ai', route: { path: '/chat' } } as unknown as Request;
    const res = { once: (event: string, fn: () => void) => (listeners[event] = fn) } as unknown as Response;

    context.with(ctx, () => runWithRequestId('req-9', () => httpTracingMiddleware(req, res, (() => undefined) as NextFunction)));
    listeners['finish']!();
    server.end();

    assert.equal(getRPCMetadata(ctx)?.route, '/api/ai/chat');
    assert.equal(spans.getFinishedSpans()[0]!.attributes['smarttrip.request_id'], 'req-9');
  });
});

/** Exposes the protected formatters. */
class TestLogger extends RequestAwareLogger {
  contextOf(name: string): string {
    return this.formatContext(name);
  }

  json(message: string): Record<string, unknown> {
    return this.getJsonLogObject(message, { context: 'Test', logLevel: 'log' });
  }
}

describe('trace id in log lines', () => {
  beforeEach(() => installTestTracing());

  it('text and json lines carry the active trace id next to the request id', () => {
    const text = new TestLogger('text', { colors: false });
    const json = new TestLogger('json');
    trace.getTracer('test').startActiveSpan('work', (span) => {
      const traceId = span.spanContext().traceId;
      runWithRequestId('req-3', () => {
        assert.match(text.contextOf('BriefingService'), new RegExp(`^\\[req=req-3 trace=${traceId}\\] \\[BriefingService\\]`));
        assert.equal(json.json('hello').traceId, traceId);
        assert.equal(json.json('hello').requestId, 'req-3');
      });
      span.end();
    });
  });

  it('no span, no trace id', () => {
    const text = new TestLogger('text', { colors: false });
    assert.doesNotMatch(text.contextOf('Bootstrap'), /trace=/);
    assert.equal(new TestLogger('json').json('hello').traceId, undefined);
  });
});
