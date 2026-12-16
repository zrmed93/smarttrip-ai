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
});
