import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { CircuitBreakerRegistry } from '../common/circuit-breaker.registry.js';
import { MetricsService } from './metrics.service.js';

/** Value of the first sample line of `name` whose labels include every given label. */
function sample(text: string, name: string, ...labels: string[]): number | undefined {
  const line = text
    .split('\n')
    .find((l) => (l.startsWith(`${name}{`) || l.startsWith(`${name} `)) && labels.every((label) => l.includes(label)));
  return line === undefined ? undefined : Number(line.split(' ').pop());
}

describe('MetricsService', () => {
  let registry: CircuitBreakerRegistry;
  let metrics: MetricsService;

  beforeEach(() => {
    registry = new CircuitBreakerRegistry();
    metrics = new MetricsService(registry);
  });
  afterEach(() => registry.onModuleDestroy());

  it('labels every series with application="ai-service"', async () => {
    metrics.observeEventPublished('booking.briefed');
    const text = await metrics.scrape();
    assert.equal(sample(text, 'smarttrip_events_published_total', 'application="ai-service"', 'event="booking.briefed"'), 1);
  });

  it('reports circuit breaker state at scrape time and counts transitions', async () => {
    const breaker = registry.register('gemini', { volumeThreshold: 1, errorThresholdPercentage: 1, resetTimeoutMs: 60_000, rollingWindowMs: 60_000 });
    assert.equal(sample(await metrics.scrape(), 'circuit_breaker_state', 'name="gemini"'), 0);

    await assert.rejects(breaker.execute(() => Promise.reject(Object.assign(new Error('down'), { status: 503 }))));
    const text = await metrics.scrape();
    assert.equal(breaker.state, 'OPEN');
    assert.equal(sample(text, 'circuit_breaker_state', 'name="gemini"'), 1);
    assert.equal(sample(text, 'circuit_breaker_transitions_total', 'name="gemini"', 'state="OPEN"'), 1);
  });

  it('records LLM calls with tokens, and the active provider', async () => {
    metrics.setLlmProvider('gemini:gemini-3.5-flash');
    metrics.observeLlmCall('chat', 'success', 1.5, { inputTokens: 120, outputTokens: 30 });
    metrics.observeLlmCall('structured', 'fallback', 0.2);

    const text = await metrics.scrape();
    assert.equal(sample(text, 'smarttrip_llm_requests_total', 'operation="chat"', 'outcome="success"'), 1);
    assert.equal(sample(text, 'smarttrip_llm_requests_total', 'operation="structured"', 'outcome="fallback"'), 1);
    assert.equal(sample(text, 'smarttrip_llm_tokens_total', 'operation="chat"', 'type="input"'), 120);
    assert.equal(sample(text, 'smarttrip_llm_tokens_total', 'operation="chat"', 'type="output"'), 30);
    assert.equal(sample(text, 'smarttrip_llm_provider_info', 'provider="gemini:gemini-3.5-flash"'), 1);
  });

  it('records RAG searches; empty searches add no similarity sample', async () => {
    metrics.observeRagSearch('hit', 0.82);
    metrics.observeRagSearch('empty');

    const text = await metrics.scrape();
    assert.equal(sample(text, 'smarttrip_rag_searches_total', 'result="hit"'), 1);
    assert.equal(sample(text, 'smarttrip_rag_searches_total', 'result="empty"'), 1);
    assert.equal(sample(text, 'smarttrip_rag_best_similarity_count'), 1);
  });

  describe('HTTP middleware', () => {
    function request(path: string, route: string | undefined, status: number): void {
      const req = { method: 'POST', path, baseUrl: '', route: route ? { path: route } : undefined } as unknown as Request;
      const res = Object.assign(new EventEmitter(), { statusCode: status }) as unknown as Response;
      metrics.httpMiddleware()(req, res, (() => undefined) as NextFunction);
      (res as unknown as EventEmitter).emit('finish');
    }

    it('labels requests with the route template, and unmatched paths as UNMATCHED', async () => {
      request('/api/ai/chat', '/api/ai/chat', 200);
      request('/api/ai/../../etc/passwd', undefined, 404);

      const text = await metrics.scrape();
      assert.equal(sample(text, 'http_server_requests_seconds_count', 'uri="/api/ai/chat"', 'status="200"', 'method="POST"'), 1);
      assert.equal(sample(text, 'http_server_requests_seconds_count', 'uri="UNMATCHED"', 'status="404"'), 1);
      assert.doesNotMatch(text, /etc\/passwd/);
    });

    it('does not time the scrape itself', async () => {
      request('/metrics', '/metrics', 200);
      assert.equal(sample(await metrics.scrape(), 'http_server_requests_seconds_count'), undefined);
    });
  });
});
