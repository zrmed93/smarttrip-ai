import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { ExportResultCode, type ExportResult } from '@opentelemetry/core';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import { allSpanText, installTestTracing } from '../testing/tracing.js';
import { MAX_VALUE_LENGTH, RedactingSpanExporter, redactAttributes, redactSpan } from './redaction.js';

const SECRET = 'I am travelling to Djerba with my wife Leila';

/** A span the way an auto-instrumentation might write it on a failed request. */
function leakySpan(): ReadableSpan {
  const exporter = installTestTracing();
  const span = trace.getTracer('test').startSpan('POST /api/ai/chat', {
    kind: SpanKind.SERVER,
    attributes: {
      'http.request.method': 'POST',
      'url.path': '/api/ai/chat',
      'url.query': `q=${encodeURIComponent(SECRET)}`,
      'url.full': `http://ai-service:3000/api/ai/chat?q=${encodeURIComponent(SECRET)}`,
      'http.target': `/api/ai/chat?q=${encodeURIComponent(SECRET)}`,
      'gen_ai.input.messages': SECRET,
      'gen_ai.output.messages': SECRET,
      'gen_ai.prompt.0.content': SECRET,
      'gen_ai.usage.input_tokens': 42,
      'db.query.text': 'x'.repeat(2000),
    },
  });
  span.recordException(new Error(`JSON parse error near "${SECRET}"`));
  span.setStatus({ code: SpanStatusCode.ERROR, message: `Unexpected token in "${SECRET}"` });
  span.end();
  return exporter.getFinishedSpans()[0]!;
}

describe('span redaction (export chokepoint)', () => {
  it('removes user text from status, exception events, query strings and GenAI content attributes', () => {
    const redacted = redactSpan(leakySpan());

    assert.doesNotMatch(allSpanText([redacted]), /Djerba|Leila/);
    assert.deepEqual(redacted.status, { code: SpanStatusCode.ERROR });
    assert.equal(redacted.attributes['url.full'], 'http://ai-service:3000/api/ai/chat');
    assert.equal(redacted.attributes['url.query'], undefined);
    assert.equal(redacted.attributes['http.target'], undefined);
    assert.equal(redacted.attributes['gen_ai.input.messages'], undefined);
    assert.equal(redacted.attributes['gen_ai.prompt.0.content'], undefined);
    // Event kept, but only its type: no message, no stack trace.
    assert.deepEqual(redacted.events.map((e) => [e.name, e.attributes]), [['exception', { 'exception.type': 'Error' }]]);
  });

  it('keeps ids, routes, enums and numbers, and caps long values', () => {
    const redacted = redactSpan(leakySpan());
    assert.equal(redacted.name, 'POST /api/ai/chat');
    assert.equal(redacted.attributes['url.path'], '/api/ai/chat');
    assert.equal(redacted.attributes['gen_ai.usage.input_tokens'], 42);
    assert.equal((redacted.attributes['db.query.text'] as string).length, MAX_VALUE_LENGTH);
    assert.equal(redacted.spanContext().traceId.length, 32);
  });

  it('never modifies the original span (other processors see it unchanged)', () => {
    const original = leakySpan();
    redactSpan(original);
    assert.match(String(original.status.message), /Djerba/);
  });

  it('RedactingSpanExporter hands only redacted spans to the real exporter', () => {
    let exported: ReadableSpan[] = [];
    const delegate: SpanExporter = {
      export: (spans, done) => {
        exported = spans;
        done({ code: ExportResultCode.SUCCESS });
      },
      shutdown: async () => undefined,
    };
    let result: ExportResult | undefined;
    new RedactingSpanExporter(delegate).export([leakySpan()], (r) => (result = r));

    assert.equal(result?.code, ExportResultCode.SUCCESS);
    assert.equal(exported.length, 1);
    assert.doesNotMatch(allSpanText(exported), /Djerba|Leila/);
  });

  it('redactAttributes leaves safe attributes untouched', () => {
    assert.deepEqual(redactAttributes({ 'messaging.message.id': 'abc', 'http.response.status_code': 200 }), {
      'messaging.message.id': 'abc',
      'http.response.status_code': 200,
    });
  });
});
