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

  it('reads the LLM latency settings and rejects an unknown thinking level', () => {
    const llm = loadConfig({ GEMINI_THINKING_LEVEL: 'default', LLM_TIMEOUT_MS: '5000', LLM_MAX_RETRIES: '0' }).llm;
    assert.deepEqual([llm.thinkingLevel, llm.timeoutMs, llm.maxRetries], ['default', 5000, 0]);
    assert.throws(() => loadConfig({ GEMINI_THINKING_LEVEL: 'turbo' }), /GEMINI_THINKING_LEVEL/);
  });
});
