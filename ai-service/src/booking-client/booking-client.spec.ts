import 'reflect-metadata';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ItineraryService } from '../ai/itinerary.service.js';
import { createTravelTools } from '../ai/travel-tools.js';
import { CircuitOpenError } from '../common/circuit-breaker.js';
import { CircuitBreakerRegistry } from '../common/circuit-breaker.registry.js';
import { runWithRequestId } from '../common/request-context.js';
import { HttpError } from '../common/retry.js';
import { loadConfig } from '../config/app-config.js';
import type { DocumentsService } from '../documents/documents.service.js';
import type { LLMProviderStrategy } from '../llm/llm-provider.strategy.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { BookingClientService } from './booking-client.service.js';

const config = loadConfig({ BOOKING_BREAKER_VOLUME_THRESHOLD: '2', BOOKING_BREAKER_RESET_TIMEOUT_MS: '60000' });
const realFetch = globalThis.fetch;

describe('BookingClientService circuit breaker', () => {
  let registry: CircuitBreakerRegistry;
  let client: BookingClientService;
  let fetchCalls: number;
  let status: number;

  beforeEach(() => {
    fetchCalls = 0;
    status = 503;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response(status === 200 ? '{"userId":1,"fullName":"A","balance":1500,"currency":"TND"}' : 'down', { status });
    }) as typeof fetch;
    registry = new CircuitBreakerRegistry();
    client = new BookingClientService(config, registry, new MetricsService());
    client.retryPolicy.baseDelayMs = 1;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    registry.onModuleDestroy();
  });

  const open = async () => {
    for (let i = 0; i < 2; i++) await assert.rejects(client.getWallet(1), HttpError);
  };

  it('opens after the threshold, counting one sample per retried call (retries inside the breaker)', async () => {
    await open();
    assert.equal(fetchCalls, 6); // 2 calls x 3 attempts
    assert.equal(registry.snapshots()['booking-service']!.state, 'OPEN');
  });

  it('OPEN rejects with CircuitOpenError without calling booking-service or retrying', async () => {
    await open();
    await assert.rejects(client.searchHotels({ city: 'Tunis' }), CircuitOpenError);
    assert.equal(fetchCalls, 6);
  });

  it('404 fails fast and does not count against the breaker', async () => {
    status = 404;
    for (let i = 0; i < 4; i++) await assert.rejects(client.getWallet(99), HttpError);
    assert.equal(fetchCalls, 4);
    assert.equal(registry.snapshots()['booking-service']!.state, 'CLOSED');
  });

  it('chat tools answer "temporarily unavailable" while OPEN', async () => {
    await open();
    const documents = { searchPolicy: async () => [] } as unknown as DocumentsService;
    const tools = createTravelTools({ documents, bookingClient: client, userId: 1 });
    const opts = { toolCallId: 't', messages: [], context: {} } as never;

    const hotels = (await tools.searchHotels.execute!({ city: 'Tunis' }, opts)) as Record<string, unknown>;
    const wallet = (await tools.getWalletBalance.execute!({}, opts)) as Record<string, unknown>;
    for (const result of [hotels, wallet]) {
      assert.equal(result.temporarilyUnavailable, true);
      assert.match(String(result.error), /booking-service is temporarily unavailable/);
    }
    assert.equal(fetchCalls, 6);
  });

  it('itinerary rejects with CircuitOpenError (mapped to 503) while OPEN, without calling the LLM', async () => {
    await open();
    let llmCalls = 0;
    const llm = {
      name: 'fake',
      generateStructured: async () => {
        llmCalls++;
        throw new Error('not expected');
      },
    } as unknown as LLMProviderStrategy;
    const documents = { searchPolicy: async () => [] } as unknown as DocumentsService;
    const itinerary = new ItineraryService(llm, config, documents, client);

    await assert.rejects(itinerary.generate({ destination: 'Tunis', nights: 2 }), CircuitOpenError);
    assert.equal(llmCalls, 0);
  });
});

describe('BookingClientService observability', () => {
  let registry: CircuitBreakerRegistry;
  let metrics: MetricsService;
  let client: BookingClientService;
  let sentHeaders: Headers[];
  let status: number;

  beforeEach(() => {
    sentHeaders = [];
    status = 200;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sentHeaders.push(new Headers(init?.headers));
      return new Response(status === 200 ? '[]' : 'nope', { status });
    }) as typeof fetch;
    registry = new CircuitBreakerRegistry();
    metrics = new MetricsService(registry);
    client = new BookingClientService(config, registry, metrics);
    client.retryPolicy.baseDelayMs = 1;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    registry.onModuleDestroy();
  });

  it('forwards the current X-Request-Id to booking-service', async () => {
    await runWithRequestId('req-42', () => client.searchHotels({ city: 'Tunis' }));
    assert.equal(sentHeaders[0]!.get('X-Request-Id'), 'req-42');
  });

  it('sends no X-Request-Id outside a request', async () => {
    await client.searchHotels();
    assert.equal(sentHeaders[0]!.has('X-Request-Id'), false);
  });

  it('times calls by route template and outcome, never by concrete URL', async () => {
    await client.searchHotels({ city: 'Tunis' });
    status = 404;
    await assert.rejects(client.getWallet(99), HttpError);

    const text = await metrics.scrape();
    const count = (...labels: string[]) =>
      text
        .split('\n')
        .find((line) => line.startsWith('http_client_requests_seconds_count{') && labels.every((l) => line.includes(l)))
        ?.split(' ')
        .pop();
    assert.equal(count('uri="/api/core/hotels"', 'outcome="success"', 'client="booking-service"'), '1');
    assert.equal(count('uri="/api/core/wallets/{userId}"', 'outcome="client_error"'), '1');
    assert.doesNotMatch(text, /wallets\/99|city=Tunis/);
  });
});
