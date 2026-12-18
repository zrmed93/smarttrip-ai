import 'reflect-metadata';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { APICallError } from 'ai';
import { MockEmbeddingModelV4, MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { CircuitOpenError, DependencyBreaker } from '../common/circuit-breaker.js';
import { loadConfig } from '../config/app-config.js';
import { allSpanText, installTestTracing, spanNamed } from '../testing/tracing.js';
import { GeminiProvider } from './gemini.provider.js';

const PROMPT = 'Briefing for Ahmed Ben Ali: 2 nights in Djerba';
const INSTRUCTIONS = 'You are SmartTrip AI, a warm local concierge';
const ANSWER = '### Packing list\n- Linen shirts for the souk';

const usage = {
  inputTokens: { total: 120, noCache: 120, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 45, text: 45, reasoning: undefined },
};

function provider(chat: MockLanguageModelV4, breaker: DependencyBreaker) {
  const embedding = new MockEmbeddingModelV4({
    doEmbed: async () => ({ embeddings: [[3, 4]], usage: { tokens: 7 }, warnings: [] }),
  });
  return new GeminiProvider({ ...loadConfig({}).llm, maxRetries: 0, timeoutMs: 2000 }, breaker, { chat, embedding });
}

describe('GeminiProvider spans', () => {
  let spans: InMemorySpanExporter;
  let breaker: DependencyBreaker;
  beforeEach(() => {
    spans = installTestTracing();
    breaker = new DependencyBreaker('gemini', { volumeThreshold: 2, errorThresholdPercentage: 50, resetTimeoutMs: 60_000, rollingWindowMs: 60_000 });
  });
  afterEach(() => breaker.shutdown());

  it('one CLIENT span per call with model, outcome and token counts, but no prompt, instructions or answer', async () => {
    const chat = new MockLanguageModelV4({
      doGenerate: async () => ({ content: [{ type: 'text', text: ANSWER }], finishReason: { unified: 'stop', raw: 'STOP' }, usage, warnings: [] }),
    });
    const text = await provider(chat, breaker).generateText({ instructions: INSTRUCTIONS, prompt: PROMPT });
    assert.equal(text, ANSWER.trim());

    const finished = spans.getFinishedSpans();
    const span = spanNamed(finished, 'generate_content gemini-3.5-flash');
    assert.equal(span.kind, SpanKind.CLIENT);
    assert.deepEqual(
      {
        operation: span.attributes['gen_ai.operation.name'],
        provider: span.attributes['gen_ai.provider.name'],
        model: span.attributes['gen_ai.request.model'],
        outcome: span.attributes['smarttrip.llm.outcome'],
        input: span.attributes['gen_ai.usage.input_tokens'],
        output: span.attributes['gen_ai.usage.output_tokens'],
      },
      { operation: 'generate_content', provider: 'gcp.gemini', model: 'gemini-3.5-flash', outcome: 'success', input: 120, output: 45 },
    );
    const all = allSpanText(finished);
    for (const leaked of ['Ahmed', 'Djerba', 'concierge', 'Linen', 'souk']) assert.ok(!all.includes(leaked), `span data contains "${leaked}"`);
  });

  it('embeddings: span per call, never the embedded text', async () => {
    const chat = new MockLanguageModelV4({});
    await provider(chat, breaker).embed(['Hotel cap: 300 TND per night in Djerba'], 'query');
    const span = spanNamed(spans.getFinishedSpans(), 'embeddings gemini-embedding-001');
    assert.equal(span.attributes['gen_ai.usage.input_tokens'], 7);
    assert.ok(!allSpanText(spans.getFinishedSpans()).includes('Djerba'));
  });

  it('a Gemini failure degraded to the fallback is an ERROR span with the error class, not its message', async () => {
    const chat = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({ message: `quota exceeded for "${PROMPT}"`, url: 'u', requestBodyValues: {}, statusCode: 503 });
      },
    });
    const schema = z.object({ answer: z.string() });
    const result = await provider(chat, breaker).generateStructured({
      instructions: INSTRUCTIONS,
      prompt: PROMPT,
      schema,
      schemaName: 'Itinerary',
      fallback: () => ({ answer: 'fallback' }),
    });
    assert.deepEqual(result, { answer: 'fallback' });

    const span = spanNamed(spans.getFinishedSpans(), 'generate_content gemini-3.5-flash');
    assert.equal(span.attributes['smarttrip.llm.outcome'], 'fallback');
    assert.equal(span.attributes['error.type'], 'AI_APICallError');
    assert.deepEqual(span.status, { code: SpanStatusCode.ERROR });
    assert.ok(!allSpanText(spans.getFinishedSpans()).includes('Ahmed'));
  });

  it('circuit OPEN: the span records circuit_open / CircuitOpenError and Gemini is not called', async () => {
    const chat = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({ message: 'down', url: 'u', requestBodyValues: {}, statusCode: 503 });
      },
    });
    const p = provider(chat, breaker);
    await assert.rejects(p.generateText({ instructions: 'i', prompt: 'p' }));
    await assert.rejects(p.generateText({ instructions: 'i', prompt: 'p' }));
    spans.reset();

    await assert.rejects(p.generateText({ instructions: 'i', prompt: 'p' }), CircuitOpenError);
    const span = spanNamed(spans.getFinishedSpans(), 'generate_content gemini-3.5-flash');
    assert.equal(span.attributes['smarttrip.llm.outcome'], 'circuit_open');
    assert.equal(span.attributes['error.type'], 'CircuitOpenError');
  });
});
