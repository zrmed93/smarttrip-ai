/**
 * Span helpers for application code. They depend only on @opentelemetry/api: when the SDK is not
 * loaded (TRACING_ENABLED=false, unit tests without a provider) every call is a cheap no-op.
 *
 * Data policy (OWASP LLM02 / A09): a span carries ONLY identifiers, route templates, enums, counts
 * and durations. Never a prompt, a chat message, model output, a tool argument, a document excerpt,
 * a query string or an exception message. Errors are recorded as `error.type` (the error class
 * name) with status ERROR and no description. RedactingSpanExporter enforces the same rules again on
 * everything that leaves the process, including spans written by auto-instrumentation.
 */
import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  context,
  propagation,
  trace,
  type Attributes,
  type Context,
  type Span,
  type TextMapGetter,
} from '@opentelemetry/api';

export const TRACER_NAME = 'smarttrip-ai-service';

/** Custom attributes (semantic conventions have no name for these). */
export const ATTR = {
  requestId: 'smarttrip.request_id',
  eventId: 'smarttrip.event_id',
  bookingRef: 'smarttrip.booking_ref',
  outcome: 'smarttrip.outcome',
} as const;

export function tracer() {
  return trace.getTracer(TRACER_NAME);
}

/** Trace id of the active span, or undefined when there is none (startup, tracing disabled). */
export function currentTraceId(): string | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext && trace.isSpanContextValid(spanContext) ? spanContext.traceId : undefined;
}

const SAFE_ERROR_TYPE = /^[A-Za-z0-9_.$-]{1,80}$/;

/** The error class name: safe to export, unlike error.message (which can quote user text or model output). */
export function errorType(error: unknown): string {
  if (error instanceof Error) {
    for (const candidate of [error.name, error.constructor?.name]) {
      if (candidate && candidate !== 'Error' && SAFE_ERROR_TYPE.test(candidate)) return candidate;
    }
    return 'Error';
  }
  return '_OTHER';
}

/** Marks the span failed: status ERROR without a description, plus the error class as error.type. */
export function markError(span: Span, error: unknown, type = errorType(error)): void {
  span.setAttribute('error.type', type);
  span.setStatus({ code: SpanStatusCode.ERROR });
}

export interface SpanOptions {
  kind?: SpanKind;
  attributes?: Attributes;
  /** Parent context (default: the active one), e.g. the context extracted from a message. */
  parent?: Context;
}

/**
 * Runs fn inside a new active span and ends it when fn settles. A throw marks the span failed
 * (markError) and is rethrown unchanged.
 */
export async function withSpan<T>(name: string, options: SpanOptions, fn: (span: Span) => Promise<T>): Promise<T> {
  const parent = options.parent ?? context.active();
  return tracer().startActiveSpan(name, { kind: options.kind ?? SpanKind.INTERNAL, attributes: options.attributes }, parent, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      markError(span, error);
      throw error;
    } finally {
      span.end();
    }
  });
}

/** Writes the active trace context (W3C traceparent / tracestate) into an HTTP or AMQP header map. */
export function injectTraceHeaders(headers: Record<string, string>, ctx: Context = context.active()): Record<string, string> {
  propagation.inject(ctx, headers);
  return headers;
}

/** AMQP header values may arrive as strings or Buffers (longstr); anything else is ignored. */
const amqpHeaderGetter: TextMapGetter<Record<string, unknown> | undefined> = {
  keys: (carrier) => Object.keys(carrier ?? {}),
  get: (carrier, key) => {
    const value = carrier?.[key];
    if (typeof value === 'string') return value;
    if (Buffer.isBuffer(value)) return value.toString('utf8');
    return undefined;
  },
};

/**
 * The trace context carried by a message's headers (traceparent written by the producer), or the
 * root context when there is none, so a consumer span continues the producer's trace.
 */
export function extractTraceContext(headers: Record<string, unknown> | undefined): Context {
  return propagation.extract(ROOT_CONTEXT, headers, amqpHeaderGetter);
}

/** Key of the shutdown hook that src/instrumentation.ts publishes for TracingLifecycle. */
export const TRACING_SHUTDOWN_KEY = Symbol.for('smarttrip.tracing.shutdown');

/** Flushes and stops the SDK if the --import bootstrap started one (no-op otherwise). */
export async function shutdownTracing(): Promise<void> {
  const shutdown = (globalThis as Record<symbol, unknown>)[TRACING_SHUTDOWN_KEY];
  if (typeof shutdown === 'function') await (shutdown as () => Promise<void>)();
}
