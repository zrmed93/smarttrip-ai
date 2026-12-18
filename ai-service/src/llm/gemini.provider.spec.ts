import 'reflect-metadata';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { APICallError, type UIMessageChunk } from 'ai';
import { MockEmbeddingModelV4, MockLanguageModelV4, convertReadableStreamToArray } from 'ai/test';
import { z } from 'zod';
import { CircuitOpenError, DependencyBreaker } from '../common/circuit-breaker.js';
import { loadConfig } from '../config/app-config.js';
import type { LlmObserver, LlmOperation, LlmOutcome } from '../metrics/metrics.service.js';
import { GeminiProvider } from './gemini.provider.js';

const outage = () =>
  new APICallError({
    message: 'Service Unavailable',
    url: 'https://generativelanguage.googleapis.com',
    requestBodyValues: {},
    statusCode: 503,
    isRetryable: true,
  });

const schema = z.object({ answer: z.string() });
const structured = { instructions: 'i', prompt: 'p', schema, schemaName: 'T', fallback: () => ({ answer: 'fallback' }) };

/** GeminiProvider over AI SDK mock models that always fail with 503 (no network). */
function setup(observer?: LlmObserver) {
  const config = { ...loadConfig({}).llm, maxRetries: 0, timeoutMs: 2000 };
  const breaker = new DependencyBreaker('gemini', {
    volumeThreshold: 2,
    errorThresholdPercentage: 50,
    resetTimeoutMs: 60_000,
    rollingWindowMs: 60_000,
  });
  const chat = new MockLanguageModelV4({
    doGenerate: async () => {
      throw outage();
    },
    doStream: async () => {
      throw outage();
    },
  });
  const embedding = new MockEmbeddingModelV4({
    doEmbed: async () => {
      throw outage();
    },
  });
  const provider = new GeminiProvider(config, breaker, { chat, embedding }, observer);
  return { provider, breaker, chat, embedding };
}

async function openBreaker(provider: GeminiProvider) {
  await provider.generateStructured(structured);
  await provider.generateStructured(structured);
}

async function streamText(stream: ReadableStream<UIMessageChunk>): Promise<string> {
  const chunks = await convertReadableStreamToArray(stream);
  return chunks.map((c) => (c.type === 'text-delta' ? c.delta : c.type === 'error' ? c.errorText : '')).join('');
}

describe('GeminiProvider circuit breaker', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });
  afterEach(() => s.breaker.shutdown());

  it('generateStructured: failures return the fallback and open the breaker; OPEN skips Gemini', async () => {
    await openBreaker(s.provider);
    assert.equal(s.breaker.state, 'OPEN');
    const callsWhenOpened = s.chat.doGenerateCalls.length;

    assert.deepEqual(await s.provider.generateStructured(structured), { answer: 'fallback' });
    assert.equal(s.chat.doGenerateCalls.length, callsWhenOpened);
  });

  it('a 400 from Gemini does not count against the breaker', async () => {
    const bad = new APICallError({ message: 'bad schema', url: 'u', requestBodyValues: {}, statusCode: 400 });
    const chat = new MockLanguageModelV4({
      doGenerate: async () => {
        throw bad;
      },
    });
    const provider = new GeminiProvider({ ...loadConfig({}).llm, maxRetries: 0 }, s.breaker, { chat, embedding: s.embedding });
    for (let i = 0; i < 4; i++) await provider.generateStructured(structured);
    assert.equal(s.breaker.state, 'CLOSED');
  });

  it('generateText: OPEN rejects with CircuitOpenError without calling Gemini', async () => {
    await openBreaker(s.provider);
    const calls = s.chat.doGenerateCalls.length;
    await assert.rejects(s.provider.generateText({ instructions: 'i', prompt: 'p' }), CircuitOpenError);
    assert.equal(s.chat.doGenerateCalls.length, calls);
  });

  it('embed: OPEN fails fast with CircuitOpenError and never returns mock vectors', async () => {
    await openBreaker(s.provider);
    await assert.rejects(s.provider.embed(['hotel cap'], 'document'), (error: unknown) => {
      assert.ok(error instanceof CircuitOpenError);
      assert.equal(error.dependency, 'gemini');
      return true;
    });
    assert.equal(s.embedding.doEmbedCalls.length, 0);
  });

  it('streamChat: OPEN answers from FallbackMockProvider without calling Gemini', async () => {
    await openBreaker(s.provider);
    const stream = s.provider.streamChat({ instructions: 'i', messages: [{ role: 'user', content: 'hello' }], tools: {}, maxSteps: 2 });
    const text = await streamText(stream);
    assert.match(text, /Gemini is temporarily unavailable/);
    assert.equal(s.chat.doStreamCalls.length, 0);
  });

  it('streamChat: failed streams are counted, so an outage opens the breaker', async () => {
    for (let i = 0; i < 2; i++) {
      const stream = s.provider.streamChat({ instructions: 'i', messages: [{ role: 'user', content: 'hi' }], tools: {}, maxSteps: 1 });
      assert.match(await streamText(stream), /temporarily unavailable/);
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(s.chat.doStreamCalls.length, 2);
    assert.equal(s.breaker.state, 'OPEN');
  });
});

describe('GeminiProvider metrics', () => {
  it('reports each call with its operation and outcome (fallback, error, circuit_open)', async () => {
    const calls: Array<[LlmOperation, LlmOutcome]> = [];
    const s = setup({ observeLlmCall: (operation, outcome, seconds) => {
      assert.ok(seconds >= 0);
      calls.push([operation, outcome]);
    } });
    try {
      await s.provider.generateStructured(structured); // 503 -> deterministic fallback
      await assert.rejects(s.provider.generateText({ instructions: 'i', prompt: 'p' })); // 503 -> error, breaker opens
      await assert.rejects(s.provider.embed(['x'], 'query'), CircuitOpenError);
      await s.provider.generateStructured(structured);

      assert.deepEqual(calls, [
        ['structured', 'fallback'],
        ['text', 'error'],
        ['embed', 'circuit_open'],
        ['structured', 'circuit_open'],
      ]);
    } finally {
      s.breaker.shutdown();
    }
  });
});
