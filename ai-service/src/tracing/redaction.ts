import type { Attributes } from '@opentelemetry/api';
import type { ExportResult } from '@opentelemetry/core';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';

/**
 * Last line of defence for the span data policy (see spans.ts): every span is rewritten here before
 * it leaves the process, whoever created it (our code, the http or pg instrumentation).
 *
 *  - status description dropped (instrumentations put error messages there; the ERROR code stays)
 *  - exception events keep only exception.type (no message, no stack trace)
 *  - url.query / http.target dropped, url.full / http.url cut at "?" (query strings carry user input)
 *  - any attribute whose name says it holds GenAI content (gen_ai.prompt*, gen_ai.completion*,
 *    gen_ai.input.messages, ...) or a message body is dropped
 *  - string values capped at MAX_VALUE_LENGTH
 *
 * booking-service applies the same rules in RedactingSpanExporter.java.
 */
const DROPPED_KEYS = new Set(['url.query', 'http.target', 'messaging.message.body']);
const DROPPED_PREFIXES = [
  'gen_ai.prompt',
  'gen_ai.completion',
  'gen_ai.input.',
  'gen_ai.output.',
  'gen_ai.system_instructions',
  'gen_ai.tool.call.arguments',
  'gen_ai.tool.call.result',
  'ai.prompt',
  'ai.response',
  'ai.toolCall.args',
  'ai.toolCall.result',
  'http.request.body',
  'http.response.body',
];
const URL_KEYS = new Set(['url.full', 'http.url']);
export const MAX_VALUE_LENGTH = 512;

export function redactAttributes(attributes: Attributes | undefined): Attributes {
  const out: Attributes = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (DROPPED_KEYS.has(key) || DROPPED_PREFIXES.some((p) => key.startsWith(p))) continue;
    if (typeof value === 'string') {
      const v = URL_KEYS.has(key) ? value.split('?')[0] : value;
      out[key] = v.length > MAX_VALUE_LENGTH ? v.slice(0, MAX_VALUE_LENGTH) : v;
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** A read-only view of the span with the policy applied; the original span is not modified. */
export function redactSpan(span: ReadableSpan): ReadableSpan {
  return Object.create(span, {
    status: { value: { code: span.status.code }, enumerable: true },
    attributes: { value: redactAttributes(span.attributes), enumerable: true },
    events: {
      value: span.events.map((event) =>
        event.name === 'exception'
          ? {
              ...event,
              attributes: event.attributes?.['exception.type'] !== undefined ? { 'exception.type': event.attributes['exception.type'] } : {},
            }
          : { ...event, attributes: redactAttributes(event.attributes) },
      ),
      enumerable: true,
    },
  }) as ReadableSpan;
}

/** Wraps the real exporter (OTLP) so that only redacted spans are exported. */
export class RedactingSpanExporter implements SpanExporter {
  constructor(private readonly delegate: SpanExporter) {}

  export(spans: ReadableSpan[], resultCallback: (result: ExportResult) => void): void {
    this.delegate.export(spans.map(redactSpan), resultCallback);
  }

  shutdown(): Promise<void> {
    return this.delegate.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.delegate.forceFlush?.() ?? Promise.resolve();
  }
}
