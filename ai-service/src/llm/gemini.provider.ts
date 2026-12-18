import { Logger } from '@nestjs/common';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { Span } from '@opentelemetry/api';
import {
  embedMany,
  generateObject,
  generateText,
  stepCountIs,
  streamText,
  type EmbeddingModel,
  type LanguageModel,
  type UIMessageChunk,
} from 'ai';
import { CircuitOpenError, isTimeout, type DependencyBreaker } from '../common/circuit-breaker.js';
import type { AppConfig } from '../config/app-config.js';
import type { LlmObserver, LlmOperation, LlmOutcome, LlmTokenUsage } from '../metrics/metrics.service.js';
import { FallbackMockProvider } from './fallback-mock.provider.js';
import { endLlmSpan, inSpan, startLlmSpan } from './llm-tracing.js';
import type {
  ChatStreamRequest,
  EmbeddingPurpose,
  LLMProviderStrategy,
  StructuredRequest,
  TextRequest,
} from './llm-provider.strategy.js';
import { normalize } from './vector-math.js';

/** Models used by the provider; overridable so tests run against AI SDK mock models (no network). */
export interface GeminiModels {
  chat: LanguageModel;
  embedding: EmbeddingModel;
}

/**
 * Default strategy: Google Gemini through the Vercel AI SDK.
 *
 * Every Gemini call runs through the "gemini" circuit breaker (the AI SDK's own maxRetries run
 * inside it). While the breaker is OPEN nothing is sent to Gemini and each operation degrades
 * exactly like a failure would:
 *  - streamChat         -> FallbackMockProvider (offline answers built from the real tools)
 *  - generateStructured -> request.fallback() (deterministic result from business logic)
 *  - generateText       -> rejects (the briefing worker retries, then dead-letters as before)
 *  - embed              -> rejects with CircuitOpenError (HTTP 503). Never mock vectors: they
 *                          would be written to, or searched against, the real RAG store.
 *
 * Each call is reported to the LlmObserver (smarttrip_llm_* metrics): latency, outcome
 * (success / error / fallback / circuit_open) and token usage, and traced as a CLIENT span
 * ("chat gemini-3.5-flash", see llm-tracing.ts) with the same outcome and token counts, never the
 * prompt or the answer. The AI SDK's experimental_telemetry is not enabled for the same reason.
 */
export class GeminiProvider implements LLMProviderStrategy {
  private readonly logger = new Logger(GeminiProvider.name);
  private readonly models: GeminiModels;
  private readonly offline: FallbackMockProvider;
  readonly name: string;

  constructor(
    private readonly config: AppConfig['llm'],
    private readonly breaker: DependencyBreaker,
    models?: GeminiModels,
    private readonly observer: LlmObserver = { observeLlmCall: () => undefined },
  ) {
    if (!models && !config.apiKey) throw new Error('GeminiProvider requires GEMINI_API_KEY');
    if (models) {
      this.models = models;
    } else {
      const google = createGoogleGenerativeAI({ apiKey: config.apiKey });
      this.models = { chat: google(config.chatModel), embedding: google.embedding(config.embeddingModel) };
    }
    this.offline = new FallbackMockProvider(
      config.embeddingDimensions,
      'Gemini is temporarily unavailable, so this answer comes from offline mode.',
    );
    this.name = `gemini:${config.chatModel}`;
  }

  /** Controls shared by every generation call: thinking depth, retry count and the output token cap (OWASP LLM10). */
  private get generationOptions() {
    const { thinkingLevel, maxRetries, maxOutputTokens } = this.config;
    return {
      maxRetries,
      maxOutputTokens,
      ...(thinkingLevel === 'default'
        ? {}
        : { providerOptions: { google: { thinkingConfig: { thinkingLevel } } } }),
    };
  }

  streamChat(request: ChatStreamRequest): ReadableStream<UIMessageChunk> {
    const { instructions, messages, tools, maxSteps } = request;
    const totalMs = this.config.timeoutMs * maxSteps;
    let stream: ReadableStream<UIMessageChunk> | undefined;
    const started = performance.now();
    let usage: LlmTokenUsage | undefined;
    // The span covers the whole streamed turn; tool calls (booking-service) run inside it.
    const span = this.startSpan('chat');

    // The breaker samples the whole streamed turn: the promise settles when the stream ends.
    // DependencyBreaker invokes the thunk synchronously when it admits the call, so `stream`
    // is set right after execute() returns, or left undefined when the breaker rejects.
    this.breaker
      .execute(
        () =>
          new Promise<void>((resolve, reject) => {
            let settled = false;
            const settle = (error?: unknown) => {
              if (settled) return;
              settled = true;
              clearTimeout(guard);
              this.observe('chat', started, error === undefined ? 'success' : 'error', usage, span, error);
              if (error === undefined) resolve();
              else reject(error);
            };
            // A stream nobody reads never ends: settle neutrally so a HALF_OPEN trial cannot hang forever.
            const guard = setTimeout(() => settle(), totalMs + 5000);
            guard.unref();

            const result = inSpan(span, () =>
              streamText({
                model: this.models.chat,
                instructions,
                messages,
                tools,
                stopWhen: stepCountIs(maxSteps),
                ...this.generationOptions,
                // Each model round trip gets the LLM budget; a hung step ends the turn instead of the spinner running forever.
                timeout: { stepMs: this.config.timeoutMs, totalMs },
                onError: ({ error }) => {
                  this.logger.error(`streamText failed: ${describe(error)}`);
                  settle(error);
                },
                onFinish: (event) => {
                  usage = event.totalUsage;
                  settle();
                },
                // Timeouts end the stream through onAbort: they count as failures, other aborts do not.
                onAbort: ({ reason }) => settle(isTimeout(reason) ? reason : undefined),
              }),
            );
            stream = result.toUIMessageStream({
              onError: (error) => `The AI assistant is temporarily unavailable (${describe(error)}).`,
            });
          }),
      )
      .catch(() => undefined); // outcome already logged; it only feeds the breaker

    if (stream) return stream;
    this.observe('chat', started, 'circuit_open', undefined, span);
    this.logger.warn('Gemini circuit open: answering chat with FallbackMockProvider');
    return this.offline.streamChat(request);
  }

  async generateStructured<T>({
    instructions,
    prompt,
    schema,
    schemaName,
    schemaDescription,
    fallback,
  }: StructuredRequest<T>): Promise<T> {
    const started = performance.now();
    const span = this.startSpan('structured');
    try {
      const { object, usage } = await this.breaker.execute(() =>
        inSpan(span, () =>
          generateObject({
            model: this.models.chat,
            instructions,
            prompt,
            schema,
            schemaName,
            schemaDescription,
            ...this.generationOptions,
            timeout: this.config.timeoutMs,
          }),
        ),
      );
      this.observe('structured', started, 'success', usage, span);
      return object as T;
    } catch (error) {
      this.observe('structured', started, error instanceof CircuitOpenError ? 'circuit_open' : 'fallback', undefined, span, error);
      // Degrade instead of breaking the user flow: the fallback is computed by business logic from real data.
      this.logger.warn(
        error instanceof CircuitOpenError
          ? `generateObject(${schemaName}) skipped, Gemini circuit open: using deterministic fallback`
          : `generateObject(${schemaName}) failed, using deterministic fallback: ${describe(error)}`,
      );
      return schema.parse(fallback());
    }
  }

  async generateText({ instructions, prompt }: TextRequest): Promise<string> {
    const { text } = await this.measure('text', () =>
      this.breaker.execute(() =>
        generateText({
          model: this.models.chat,
          instructions,
          prompt,
          ...this.generationOptions,
          timeout: this.config.timeoutMs,
        }),
      ),
      (result) => result.usage,
    );
    return text.trim();
  }

  async embed(values: string[], purpose: EmbeddingPurpose): Promise<number[][]> {
    if (values.length === 0) return [];
    const { embeddings } = await this.measure(
      'embed',
      () =>
        this.breaker.execute(() =>
          embedMany({
            model: this.models.embedding,
            values,
            maxParallelCalls: 2,
            maxRetries: this.config.maxRetries,
            // A chat query is one short text; a policy upload may span several batched requests.
            abortSignal: AbortSignal.timeout(purpose === 'query' ? this.config.timeoutMs : this.config.timeoutMs * 4),
            providerOptions: {
              google: {
                outputDimensionality: this.config.embeddingDimensions,
                taskType: purpose === 'document' ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY',
              },
            },
          }),
        ),
      (result) => ({ inputTokens: result.usage.tokens }),
    );
    // Truncated Matryoshka embeddings are not unit-length: re-normalise for cosine search.
    return embeddings.map(normalize);
  }

  /** Runs a call and reports it: success with its token usage, or error / circuit_open (the error is rethrown). */
  private async measure<R>(operation: LlmOperation, call: () => Promise<R>, usageOf: (result: R) => LlmTokenUsage): Promise<R> {
    const started = performance.now();
    const span = this.startSpan(operation);
    try {
      const result = await inSpan(span, call);
      this.observe(operation, started, 'success', usageOf(result), span);
      return result;
    } catch (error) {
      this.observe(operation, started, error instanceof CircuitOpenError ? 'circuit_open' : 'error', undefined, span, error);
      throw error;
    }
  }

  private startSpan(operation: LlmOperation): Span {
    return startLlmSpan(operation, operation === 'embed' ? this.config.embeddingModel : this.config.chatModel);
  }

  /** Reports the call to the metrics observer and ends its span with the same outcome. */
  private observe(operation: LlmOperation, started: number, outcome: LlmOutcome, usage?: LlmTokenUsage, span?: Span, error?: unknown): void {
    this.observer.observeLlmCall(operation, outcome, (performance.now() - started) / 1000, usage);
    if (span) endLlmSpan(span, outcome, usage, error);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
