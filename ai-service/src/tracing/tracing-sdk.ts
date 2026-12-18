import type { IncomingMessage } from 'node:http';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { startNodeSdk } from '@opentelemetry/sdk-node';
import {
  BatchSpanProcessor,
  NoopSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import { RedactingSpanExporter } from './redaction.js';
import type { TracingSettings } from './tracing-settings.js';

/** Health checks, probes and Prometheus scrapes would be most of the traces and say nothing. */
const UNTRACED_PATHS = new Set(['/metrics', '/api/ai/health']);

export function isUntracedRequest(url: string | undefined): boolean {
  return UNTRACED_PATHS.has((url ?? '/').split('?')[0]);
}

/** Bounded: a slow or missing collector delays neither requests (batched, async) nor shutdown. */
const EXPORT_TIMEOUT_MS = 5000;

export function spanProcessorsFor(settings: TracingSettings): SpanProcessor[] {
  if (!settings.exportEndpoint) {
    // Not exporting, but a tracer provider still runs: trace ids in logs, traceparent forwarded.
    return [new NoopSpanProcessor()];
  }
  const exporter = new RedactingSpanExporter(new OTLPTraceExporter({ url: settings.exportEndpoint, timeoutMillis: EXPORT_TIMEOUT_MS }));
  return [new BatchSpanProcessor({ exporter, exportTimeoutMillis: EXPORT_TIMEOUT_MS, maxQueueSize: 2048 })];
}

/**
 * Starts the OpenTelemetry Node SDK: traces only (metrics stay with prom-client, logs on stdout),
 * W3C traceparent propagation only (no baggage: it would forward arbitrary client data), and two
 * auto-instrumentations:
 *  - http: one SERVER span per inbound request, continuing the caller's traceparent (the gateway
 *    removes client-supplied ones). Outbound http.request is not instrumented: calls to
 *    booking-service and Gemini use fetch and get explicit spans (BookingClientService, GeminiProvider).
 *  - pg: one span per ai_db query, only inside a traced request or message. SQL text uses $n
 *    placeholders; parameter values are never recorded (enhancedDatabaseReporting off).
 * RabbitMQ publish/consume spans are explicit too (AmqpConnection, BookingConfirmedConsumer).
 * The AI SDK's own telemetry (experimental_telemetry) stays off: it records prompts and outputs.
 */
export function startTracing(settings: TracingSettings): { shutdown: () => Promise<void> } {
  return startNodeSdk({
    logLevel: settings.diagLogLevel,
    resourceAttributes: { 'service.name': settings.serviceName, 'service.namespace': 'smarttrip' },
    propagators: [new W3CTraceContextPropagator()],
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(settings.sampleRatio) }),
    spanProcessors: spanProcessorsFor(settings),
    metricReaders: [],
    logRecordProcessors: [],
    instrumentations: [
      new HttpInstrumentation({
        disableOutgoingRequestInstrumentation: true,
        ignoreIncomingRequestHook: (request: IncomingMessage) => isUntracedRequest(request.url),
      }),
      new PgInstrumentation({ requireParentSpan: true, enhancedDatabaseReporting: false }),
    ],
  });
}
