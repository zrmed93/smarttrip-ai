import 'reflect-metadata';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ItineraryService } from '../ai/itinerary.service.js';
import { createTravelTools } from '../ai/travel-tools.js';
import { CircuitOpenError } from '../common/circuit-breaker.js';
import { CircuitBreakerRegistry } from '../common/circuit-breaker.registry.js';
import { HttpError } from '../common/retry.js';
import { loadConfig } from '../config/app-config.js';
import type { DocumentsService } from '../documents/documents.service.js';
import type { LLMProviderStrategy } from '../llm/llm-provider.strategy.js';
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
    client = new BookingClientService(config, registry);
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
    const tools = createTravelTools({ documents, bookingClient: client, defaultUserId: 1 });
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
