import 'reflect-metadata';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type pg from 'pg';
import { CircuitBreakerRegistry } from './common/circuit-breaker.registry.js';
import { HttpError } from './common/retry.js';
import { HealthController } from './health.controller.js';
import type { LLMProviderStrategy } from './llm/llm-provider.strategy.js';
import type { AmqpConnection } from './rabbitmq/amqp-connection.service.js';
import type { VectorStore } from './vector-store/vector-store.js';

const settings = { volumeThreshold: 1, errorThresholdPercentage: 50, resetTimeoutMs: 60_000, rollingWindowMs: 60_000 };

describe('HealthController circuit breakers', () => {
  let registry: CircuitBreakerRegistry;
  beforeEach(() => {
    registry = new CircuitBreakerRegistry();
  });
  afterEach(() => registry.onModuleDestroy());

  const controller = () =>
    new HealthController(
      { query: async () => ({ rows: [] }) } as unknown as pg.Pool,
      { name: 'gemini:test' } as LLMProviderStrategy,
      { isConnected: true } as AmqpConnection,
      { name: 'pgvector', isHealthy: async () => true } as unknown as VectorStore,
      registry,
    );

  it('reports "ok" with every breaker CLOSED', async () => {
    registry.register('gemini', settings);
    registry.register('booking-service', settings);
    const health = await controller().health();
    assert.equal(health.status, 'ok');
    assert.equal(health.circuitBreakers['gemini']!.state, 'CLOSED');
    assert.equal(health.circuitBreakers['booking-service']!.status, 'up');
  });

  it('reports "degraded" (not DOWN) when a breaker is OPEN; other dependencies unchanged', async () => {
    const booking = registry.register('booking-service', settings);
    await booking.execute(() => Promise.reject(new HttpError(503, 'u', ''))).catch(() => undefined);

    const health = await controller().health();
    assert.equal(health.status, 'degraded');
    assert.equal(health.circuitBreakers['booking-service']!.state, 'OPEN');
    assert.equal(health.circuitBreakers['booking-service']!.status, 'degraded');
    assert.ok(health.circuitBreakers['booking-service']!.retryAfterMs > 0);
    assert.equal(health.database, 'up');
  });
});
