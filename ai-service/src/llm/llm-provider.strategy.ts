import type { ModelMessage, ToolSet, UIMessageChunk } from 'ai';
import type { z } from 'zod';

/**
 * Strategy Pattern: the single abstraction business logic depends on for anything LLM-related.
 * Implementations: GeminiProvider (default) and FallbackMockProvider (offline/demo).
 * Selected once in LlmModule and injected with @Inject(LLM_PROVIDER), so swapping the backend
 * never touches DocumentsService, ChatService, ItineraryService or the RabbitMQ worker.
 */
export const LLM_PROVIDER = Symbol('LLM_PROVIDER');

export type EmbeddingPurpose = 'document' | 'query';

export interface ChatStreamRequest {
  instructions: string;
  messages: ModelMessage[];
  tools: ToolSet;
  /** Upper bound on LLM <-> tool round trips. */
  maxSteps: number;
}

export interface StructuredRequest<T> {
  instructions: string;
  prompt: string;
  schema: z.ZodType<T>;
  schemaName: string;
  schemaDescription?: string;
  /**
   * Deterministic result computed by business logic from real data. Non-generative
   * backends (the mock) return it as-is; generative ones ignore it.
   */
  fallback: () => T;
}

export interface TextRequest {
  instructions: string;
  prompt: string;
}

export interface LLMProviderStrategy {
  /** Human-readable id, e.g. "gemini:gemini-2.5-flash" or "mock". */
  readonly name: string;

  /** Streams an assistant turn (with tool calling) as Vercel AI SDK UI message chunks. */
  streamChat(request: ChatStreamRequest): ReadableStream<UIMessageChunk>;

  /** Produces an object validated against the given Zod schema. */
  generateStructured<T>(request: StructuredRequest<T>): Promise<T>;

  /** Produces free-form text (markdown). */
  generateText(request: TextRequest): Promise<string>;

  /** Embeds texts into fixed-size vectors (dimension = EMBEDDING_DIMENSIONS, 768). */
  embed(values: string[], purpose: EmbeddingPurpose): Promise<number[][]>;
}
