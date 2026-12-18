/**
 * Test support (excluded from the build): a real OpenTelemetry tracer provider that keeps finished
 * spans in memory, with the same W3C propagator and AsyncLocalStorage context manager as production.
 */
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';

let exporter: InMemorySpanExporter | undefined;

/** Installs the in-memory provider once per test process and clears previously recorded spans. */
export function installTestTracing(): InMemorySpanExporter {
  if (!exporter) {
    exporter = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  }
  exporter.reset();
  return exporter;
}

/** A sampled W3C traceparent from an upstream service (booking-service's outbox relay, for instance). */
export const UPSTREAM = {
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  spanId: '00f067aa0ba902b7',
  get traceparent() {
    return `00-${this.traceId}-${this.spanId}-01`;
  },
};

export function spanNamed(spans: ReadableSpan[], name: string): ReadableSpan {
  const span = spans.find((s) => s.name === name);
  if (!span) throw new Error(`no span "${name}" in [${spans.map((s) => s.name).join(', ')}]`);
  return span;
}

/** Every string an exported span carries: name, attribute values, event names and attributes, status. */
export function allSpanText(spans: ReadableSpan[]): string {
  return JSON.stringify(
    spans.map((s) => ({ name: s.name, attributes: s.attributes, events: s.events.map((e) => [e.name, e.attributes]), status: s.status })),
  );
}
