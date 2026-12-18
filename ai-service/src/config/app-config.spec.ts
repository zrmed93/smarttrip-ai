import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from './app-config.js';

describe('loadConfig', () => {
  it('defaults to the isolated ai_db database and the shared event topology', () => {
    const c = loadConfig({});
    assert.deepEqual([c.db.database, c.db.user], ['ai_db', 'ai_user']);
    assert.equal(c.rabbitmq.exchange, 'smarttrip.events');
    assert.deepEqual(c.rabbitmq.bookingConfirmed, {
      routingKey: 'booking.confirmed',
      queue: 'smarttrip.booking.confirmed',
      deadLetterRoutingKey: 'booking.confirmed.dead',
    });
    assert.deepEqual(c.rabbitmq.bookingBriefed, {
      routingKey: 'booking.briefed',
      queue: 'smarttrip.booking.briefed',
      deadLetterRoutingKey: 'booking.briefed.dead',
    });
  });

  it('reads GEMINI_API_KEY, falling back to GOOGLE_GENERATIVE_AI_API_KEY', () => {
    assert.equal(loadConfig({ GEMINI_API_KEY: 'a', GOOGLE_GENERATIVE_AI_API_KEY: 'b' }).llm.apiKey, 'a');
    assert.equal(loadConfig({ GOOGLE_GENERATIVE_AI_API_KEY: 'b' }).llm.apiKey, 'b');
    assert.equal(loadConfig({ GEMINI_API_KEY: '  ' }).llm.apiKey, undefined);
  });

  it('defaults to low thinking, a 30 s LLM timeout and one retry', () => {
    const { thinkingLevel, timeoutMs, maxRetries } = loadConfig({}).llm;
    assert.deepEqual({ thinkingLevel, timeoutMs, maxRetries }, { thinkingLevel: 'low', timeoutMs: 30000, maxRetries: 1 });
  });

  it('defaults and overrides the per-dependency circuit breaker settings', () => {
    const d = loadConfig({}).circuitBreakers;
    assert.deepEqual(d.gemini, { volumeThreshold: 5, errorThresholdPercentage: 50, resetTimeoutMs: 30000, rollingWindowMs: 60000 });
    assert.deepEqual(d.bookingService, { volumeThreshold: 5, errorThresholdPercentage: 50, resetTimeoutMs: 15000, rollingWindowMs: 60000 });
    const o = loadConfig({ BOOKING_BREAKER_VOLUME_THRESHOLD: '3', GEMINI_BREAKER_RESET_TIMEOUT_MS: '5000', BREAKER_ROLLING_WINDOW_MS: '20000' }).circuitBreakers;
    assert.deepEqual([o.bookingService.volumeThreshold, o.gemini.resetTimeoutMs, o.gemini.rollingWindowMs], [3, 5000, 20000]);
    assert.throws(() => loadConfig({ GEMINI_BREAKER_ERROR_PERCENT: '100' }), /GEMINI_BREAKER_ERROR_PERCENT/);
  });

  it('reads the LLM latency settings and rejects an unknown thinking level', () => {
    const llm = loadConfig({ GEMINI_THINKING_LEVEL: 'default', LLM_TIMEOUT_MS: '5000', LLM_MAX_RETRIES: '0' }).llm;
    assert.deepEqual([llm.thinkingLevel, llm.timeoutMs, llm.maxRetries], ['default', 5000, 0]);
    assert.throws(() => loadConfig({ GEMINI_THINKING_LEVEL: 'turbo' }), /GEMINI_THINKING_LEVEL/);
  });

  it('caps LLM output tokens (default 8192) and rejects absurd values', () => {
    assert.equal(loadConfig({}).llm.maxOutputTokens, 8192);
    assert.equal(loadConfig({ LLM_MAX_OUTPUT_TOKENS: '2048' }).llm.maxOutputTokens, 2048);
    assert.throws(() => loadConfig({ LLM_MAX_OUTPUT_TOKENS: '10' }), /LLM_MAX_OUTPUT_TOKENS/);
  });

  it('reads the policy query-rewrite threshold (default 0.6, 0 disables) and rejects values outside 0..1', () => {
    assert.equal(loadConfig({}).rag.rewriteBelowSimilarity, 0.6);
    assert.equal(loadConfig({ POLICY_REWRITE_BELOW_SIMILARITY: '0' }).rag.rewriteBelowSimilarity, 0);
    assert.throws(() => loadConfig({ POLICY_REWRITE_BELOW_SIMILARITY: '1.5' }), /POLICY_REWRITE_BELOW_SIMILARITY/);
  });

  it('defaults to open uploads and requires a strong key in key mode', () => {
    assert.deepEqual(loadConfig({}).uploads, { mode: 'open', apiKey: undefined });
    assert.throws(() => loadConfig({ UPLOAD_MODE: 'key' }), /UPLOAD_API_KEY/);
    assert.throws(() => loadConfig({ UPLOAD_MODE: 'key', UPLOAD_API_KEY: 'short' }), /UPLOAD_API_KEY/);
    const key = 'k'.repeat(32);
    assert.deepEqual(loadConfig({ UPLOAD_MODE: 'key', UPLOAD_API_KEY: ` ${key} ` }).uploads, { mode: 'key', apiKey: key });
  });
});
