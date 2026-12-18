import { Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import { CircuitOpenError, isTimeout, type BreakerState } from '../common/circuit-breaker.js';
import { CircuitBreakerRegistry } from '../common/circuit-breaker.registry.js';

/** Path Prometheus scrapes (outside the /api/ai prefix, so neither the gateway nor the ingress routes it). */
export const METRICS_PATH = '/metrics';

export type LlmOperation = 'chat' | 'structured' | 'text' | 'embed';
/** success | error (failed, no degradation) | fallback (failed, degraded to a deterministic result) | circuit_open (not sent). */
export type LlmOutcome = 'success' | 'error' | 'fallback' | 'circuit_open';
export interface LlmTokenUsage {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
}

/** What GeminiProvider reports; kept as an interface so the provider does not depend on prom-client. */
export interface LlmObserver {
  observeLlmCall(operation: LlmOperation, outcome: LlmOutcome, seconds: number, usage?: LlmTokenUsage): void;
}

export type ConsumeOutcome = 'processed' | 'duplicate' | 'malformed' | 'failed';
export type ClientOutcome = 'success' | 'client_error' | 'server_error' | 'timeout' | 'network_error' | 'circuit_open';
/** hit: good first match; rewritten: the rephrased query's results were kept; weak: best match stays below the threshold. */
export type RagSearchResult = 'hit' | 'rewritten' | 'weak' | 'empty';

const STATE_VALUE: Record<BreakerState, number> = { CLOSED: 0, OPEN: 1, HALF_OPEN: 2 };

/**
 * Prometheus metrics of ai-service (prom-client), scraped from GET /metrics.
 * Names follow Micrometer's where both services measure the same thing (http_server_requests_seconds),
 * so one Grafana query covers booking-service and ai-service; ai-service's domain metrics are smarttrip_*.
 * Every series carries application="ai-service". Labels are bounded (route templates, fixed enums):
 * never user input, ids or model text.
 */
@Injectable()
export class MetricsService implements LlmObserver, OnModuleInit {
  readonly registry = new Registry();

  private readonly httpServer = new Histogram({
    name: 'http_server_requests_seconds',
    help: 'Inbound HTTP requests, by route template',
    labelNames: ['method', 'uri', 'status'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
    registers: [this.registry],
  });

  private readonly httpClient = new Histogram({
    name: 'http_client_requests_seconds',
    help: 'Outbound HTTP calls (retries included), by downstream service and route template',
    labelNames: ['client', 'method', 'uri', 'outcome'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [this.registry],
  });

  private readonly llmCalls = new Counter({
    name: 'smarttrip_llm_requests_total',
    help: 'LLM calls by operation and outcome (fallback / circuit_open = degraded answers)',
    labelNames: ['operation', 'outcome'] as const,
    registers: [this.registry],
  });

  private readonly llmDuration = new Histogram({
    name: 'smarttrip_llm_request_duration_seconds',
    help: 'LLM call latency (a streamed chat turn is measured until the stream ends)',
    labelNames: ['operation', 'outcome'] as const,
    buckets: [0.25, 0.5, 1, 2, 5, 10, 20, 30, 60, 120],
    registers: [this.registry],
  });

  private readonly llmTokens = new Counter({
    name: 'smarttrip_llm_tokens_total',
    help: 'Tokens reported by the LLM provider (Gemini quota)',
    labelNames: ['operation', 'type'] as const,
    registers: [this.registry],
  });

  private readonly llmProvider = new Gauge({
    name: 'smarttrip_llm_provider_info',
    help: 'Active LLM strategy (value is always 1)',
    labelNames: ['provider'] as const,
    registers: [this.registry],
  });

  private readonly breakerTransitions = new Counter({
    name: 'circuit_breaker_transitions_total',
    help: 'Circuit breaker state changes, by dependency and new state',
    labelNames: ['name', 'state'] as const,
    registers: [this.registry],
  });

  private readonly eventsConsumed = new Counter({
    name: 'smarttrip_events_consumed_total',
    help: 'Integration events consumed (malformed and failed ones are dead-lettered)',
    labelNames: ['event', 'outcome'] as const,
    registers: [this.registry],
  });

  private readonly eventDuration = new Histogram({
    name: 'smarttrip_event_processing_seconds',
    help: 'Time to process one consumed event (LLM call and publish included)',
    labelNames: ['event', 'outcome'] as const,
    buckets: [0.05, 0.1, 0.5, 1, 2, 5, 10, 20, 30, 60, 120],
    registers: [this.registry],
  });

  private readonly eventsPublished = new Counter({
    name: 'smarttrip_events_published_total',
    help: 'Integration events published and confirmed by the broker',
    labelNames: ['event'] as const,
    registers: [this.registry],
  });

  private readonly ragSearches = new Counter({
    name: 'smarttrip_rag_searches_total',
    help: 'Chat travel-policy searches: hit, rewritten (rephrased query kept), weak (best match below the threshold) or empty',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });

  private readonly ragSimilarity = new Histogram({
    name: 'smarttrip_rag_best_similarity',
    help: 'Cosine similarity of the best policy chunk returned to the model',
    buckets: [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
    registers: [this.registry],
  });

  private readonly documentsIngested = new Counter({
    name: 'smarttrip_documents_ingested_total',
    help: 'Policy PDFs ingested into the vector store',
    registers: [this.registry],
  });

  private readonly chunksIndexed = new Counter({
    name: 'smarttrip_document_chunks_indexed_total',
    help: 'Policy chunks embedded and stored',
    registers: [this.registry],
  });

  constructor(@Optional() breakers?: CircuitBreakerRegistry) {
    this.registry.setDefaultLabels({ application: 'ai-service' });
    if (breakers) {
      // Read at scrape time, so breakers registered later are included.
      new Gauge({
        name: 'circuit_breaker_state',
        help: 'Circuit breaker state per dependency: 0 = CLOSED, 1 = OPEN, 2 = HALF_OPEN',
        labelNames: ['name'] as const,
        registers: [this.registry],
        collect() {
          this.reset();
          for (const [name, snapshot] of Object.entries(breakers.snapshots())) this.set({ name }, STATE_VALUE[snapshot.state]);
        },
      });
      breakers.onStateChange((name, state) => this.breakerTransitions.inc({ name, state }));
    }
  }

  /** Process metrics (CPU, memory, event-loop lag, GC). Not in the constructor, so unit tests start no monitors. */
  onModuleInit(): void {
    collectDefaultMetrics({ register: this.registry });
  }

  /** Prometheus text exposition of every metric. */
  scrape(): Promise<string> {
    return this.registry.metrics();
  }

  /** Express middleware timing every request except the scrape itself. */
  httpMiddleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (req.path === METRICS_PATH) {
        next();
        return;
      }
      const end = this.httpServer.startTimer();
      res.once('finish', () => end({ method: req.method, uri: routeTemplate(req), status: String(res.statusCode) }));
      next();
    };
  }

  /** Times an outbound call; the outcome is derived from the result or error. */
  async timeClientCall<T>(client: string, method: string, uri: string, call: () => Promise<T>): Promise<T> {
    const end = this.httpClient.startTimer({ client, method, uri });
    try {
      const result = await call();
      end({ outcome: 'success' });
      return result;
    } catch (error) {
      end({ outcome: clientOutcome(error) });
      throw error;
    }
  }

  observeLlmCall(operation: LlmOperation, outcome: LlmOutcome, seconds: number, usage?: LlmTokenUsage): void {
    this.llmCalls.inc({ operation, outcome });
    this.llmDuration.observe({ operation, outcome }, seconds);
    if (usage?.inputTokens) this.llmTokens.inc({ operation, type: 'input' }, usage.inputTokens);
    if (usage?.outputTokens) this.llmTokens.inc({ operation, type: 'output' }, usage.outputTokens);
  }

  setLlmProvider(provider: string): void {
    this.llmProvider.reset();
    this.llmProvider.set({ provider }, 1);
  }

  observeEventConsumed(event: string, outcome: ConsumeOutcome, seconds?: number): void {
    this.eventsConsumed.inc({ event, outcome });
    if (seconds !== undefined) this.eventDuration.observe({ event, outcome }, seconds);
  }

  observeEventPublished(event: string): void {
    this.eventsPublished.inc({ event });
  }

  observeRagSearch(result: RagSearchResult, bestSimilarity?: number): void {
    this.ragSearches.inc({ result });
    if (bestSimilarity !== undefined && result !== 'empty') this.ragSimilarity.observe(bestSimilarity);
  }

  observeDocumentIngested(chunks: number): void {
    this.documentsIngested.inc();
    this.chunksIndexed.inc(chunks);
  }
}

/** "/api/ai/chat", "/api/core/wallets/:userId" style template; never the raw URL (unbounded label values). */
export function routeTemplate(req: Request): string {
  const route = (req as Request & { route?: { path?: unknown } }).route;
  return typeof route?.path === 'string' ? `${req.baseUrl ?? ''}${route.path}` : 'UNMATCHED';
}

function clientOutcome(error: unknown): ClientOutcome {
  if (error instanceof CircuitOpenError) return 'circuit_open';
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status >= 500 || status === 429 ? 'server_error' : 'client_error';
  if (isTimeout(error)) return 'timeout';
  return 'network_error';
}
