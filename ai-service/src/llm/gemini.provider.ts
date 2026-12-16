import { Logger } from '@nestjs/common';
import { createGoogleGenerativeAI, type GoogleGenerativeAIProvider } from '@ai-sdk/google';
import { embedMany, generateObject, generateText, stepCountIs, streamText, type UIMessageChunk } from 'ai';
import type { AppConfig } from '../config/app-config.js';
import type {
  ChatStreamRequest,
  EmbeddingPurpose,
  LLMProviderStrategy,
  StructuredRequest,
  TextRequest,
} from './llm-provider.strategy.js';

/** Default strategy: Google Gemini through the Vercel AI SDK. */
export class GeminiProvider implements LLMProviderStrategy {
  private readonly logger = new Logger(GeminiProvider.name);
  private readonly google: GoogleGenerativeAIProvider;
  readonly name: string;

  constructor(private readonly config: AppConfig['llm']) {
    if (!config.apiKey) throw new Error('GeminiProvider requires GEMINI_API_KEY');
    this.google = createGoogleGenerativeAI({ apiKey: config.apiKey });
    this.name = `gemini:${config.chatModel}`;
  }

  private get chatModel() {
    return this.google(this.config.chatModel);
  }

  /** Latency controls shared by every generation call: thinking depth and retry count. */
  private get generationOptions() {
    const { thinkingLevel, maxRetries } = this.config;
    return {
      maxRetries,
      ...(thinkingLevel === 'default'
        ? {}
        : { providerOptions: { google: { thinkingConfig: { thinkingLevel } } } }),
    };
  }

  streamChat({ instructions, messages, tools, maxSteps }: ChatStreamRequest): ReadableStream<UIMessageChunk> {
    const result = streamText({
      model: this.chatModel,
      instructions,
      messages,
      tools,
      stopWhen: stepCountIs(maxSteps),
      ...this.generationOptions,
      // Each model round trip gets the LLM budget; a hung step ends the turn instead of the spinner running forever.
      timeout: { stepMs: this.config.timeoutMs, totalMs: this.config.timeoutMs * maxSteps },
      onError: ({ error }) => this.logger.error(`streamText failed: ${describe(error)}`),
    });
    return result.toUIMessageStream({
      onError: (error) => `The AI assistant is temporarily unavailable (${describe(error)}).`,
    });
  }

  async generateStructured<T>({
    instructions,
    prompt,
    schema,
    schemaName,
    schemaDescription,
    fallback,
  }: StructuredRequest<T>): Promise<T> {
    try {
      const { object } = await generateObject({
        model: this.chatModel,
        instructions,
        prompt,
        schema,
        schemaName,
        schemaDescription,
        ...this.generationOptions,
        timeout: this.config.timeoutMs,
      });
      return object as T;
    } catch (error) {
      // Degrade instead of breaking the user flow: the fallback is computed by business logic from real data.
      this.logger.warn(`generateObject(${schemaName}) failed, using deterministic fallback: ${describe(error)}`);
      return schema.parse(fallback());
    }
  }

  async generateText({ instructions, prompt }: TextRequest): Promise<string> {
    const { text } = await generateText({
      model: this.chatModel,
      instructions,
      prompt,
      ...this.generationOptions,
      timeout: this.config.timeoutMs,
    });
    return text.trim();
  }

  async embed(values: string[], purpose: EmbeddingPurpose): Promise<number[][]> {
    if (values.length === 0) return [];
    const { embeddings } = await embedMany({
      model: this.google.embedding(this.config.embeddingModel),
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
    });
    // Truncated Matryoshka embeddings are not unit-length: re-normalise for cosine search.
    return embeddings.map(normalize);
  }
}

export function normalize(vector: number[]): number[] {
  const norm = Math.hypot(...vector);
  return norm === 0 ? vector : vector.map((v) => v / norm);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
