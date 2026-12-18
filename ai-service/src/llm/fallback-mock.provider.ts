import { Logger } from '@nestjs/common';
import { createUIMessageStream, generateId, type ModelMessage, type ToolSet, type UIMessageChunk } from 'ai';
import { normalize } from './vector-math.js';
import type {
  ChatStreamRequest,
  EmbeddingPurpose,
  LLMProviderStrategy,
  StructuredRequest,
  TextRequest,
} from './llm-provider.strategy.js';

/**
 * Offline strategy used when no Gemini API key is configured (or LLM_PROVIDER=mock). GeminiProvider
 * also delegates chat to an instance of it while the Gemini circuit breaker is OPEN.
 * It keeps every endpoint working end-to-end for demos and tests:
 *  - chat: keyword routing to the real tools (booking-service / pgvector), streamed as UI chunks
 *  - structured output: returns the deterministic fallback computed by business logic
 *  - embeddings: deterministic hashed bag-of-words vectors (keyword-level similarity search)
 */
export class FallbackMockProvider implements LLMProviderStrategy {
  private readonly logger = new Logger(FallbackMockProvider.name);
  readonly name = 'mock';

  constructor(
    private readonly dimensions: number,
    /** First line of every offline chat answer: says why the assistant is offline. */
    private readonly offlineNotice = 'Offline demo mode (no Gemini API key configured).',
  ) {}

  streamChat({ messages, tools }: ChatStreamRequest): ReadableStream<UIMessageChunk> {
    const question = lastUserText(messages);
    return createUIMessageStream({
      execute: async ({ writer }) => {
        const id = generateId();
        // Same chunk protocol as streamText().toUIMessageStream(): start -> text-* -> finish.
        writer.write({ type: 'start' });
        writer.write({ type: 'text-start', id });
        const answer = await this.answer(question, tools, messages).catch(
          (err: unknown) => `Offline assistant error: ${err instanceof Error ? err.message : String(err)}`,
        );
        // Emit word-by-word so the client exercises the same streaming path as Gemini.
        for (const token of answer.match(/\S+\s*/g) ?? [answer]) {
          writer.write({ type: 'text-delta', id, delta: token });
        }
        writer.write({ type: 'text-end', id });
        writer.write({ type: 'finish' });
      },
    });
  }

  async generateStructured<T>({ schema, fallback }: StructuredRequest<T>): Promise<T> {
    return schema.parse(fallback());
  }

  async generateText({ prompt }: TextRequest): Promise<string> {
    return [
      '**SmartTrip briefing (offline mode)**',
      '',
      '- Packing: light breathable clothing, a modest cover-up for medinas and mosques, sunscreen, sunglasses, comfortable walking shoes, a power adapter (type C/E, 230 V).',
      '- Money: carry some Tunisian dinars in cash for souks and taxis; cards are accepted in hotels.',
      '- Local tips: greet with "Aslema", bargain politely in souks, drink bottled water, keep your booking reference handy at check-in.',
      '',
      `_Generated without an LLM for: ${prompt.split('\n')[0]?.slice(0, 160) ?? 'your trip'}_`,
    ].join('\n');
  }

  async embed(values: string[], _purpose: EmbeddingPurpose): Promise<number[][]> {
    return values.map((text) => this.hashEmbedding(text));
  }

  // ---------------------------------------------------------------------------

  private async answer(question: string, tools: ToolSet, messages: ModelMessage[]): Promise<string> {
    const q = question.toLowerCase();
    const options = { toolCallId: generateId(), messages, context: {} };
    const run = async (name: string, input: unknown): Promise<unknown> => {
      const execute = tools[name]?.execute;
      if (!execute) return null;
      return await (execute as (i: unknown, o: typeof options) => unknown)(input, options);
    };

    const intro = `_${this.offlineNotice}_\n\n`;

    if (/(policy|allowed|maximum|limit|cap\b|rule|approval|per diem|politique)/.test(q)) {
      const policy = await run('searchTravelPolicy', { query: question });
      return `${intro}Most relevant travel-policy excerpts:\n\n\`\`\`json\n${JSON.stringify(policy, null, 2)}\n\`\`\``;
    }

    if (/(wallet|balance|budget|solde|money)/.test(q)) {
      const wallet = await run('getWalletBalance', {});
      return `${intro}Here is your wallet:\n\n\`\`\`json\n${JSON.stringify(wallet, null, 2)}\n\`\`\``;
    }

    const city = ['tunis', 'hammamet', 'sousse', 'djerba'].find((c) => q.includes(c));
    if (city || /(hotel|stay|room|night)/.test(q)) {
      const maxPrice = Number(q.match(/(\d{2,4})\s*(tnd|dt|dinar)?/)?.[1]) || undefined;
      const hotels = await run('searchHotels', {
        city: city ? city[0]!.toUpperCase() + city.slice(1) : undefined,
        maxPrice,
      });
      return `${intro}Matching hotels:\n\n\`\`\`json\n${JSON.stringify(hotels, null, 2)}\n\`\`\``;
    }

    const policy = await run('searchTravelPolicy', { query: question });
    return `${intro}Most relevant travel-policy excerpts:\n\n\`\`\`json\n${JSON.stringify(policy, null, 2)}\n\`\`\``;
  }

  /** Feature hashing of word unigrams into a unit vector (FNV-1a). */
  private hashEmbedding(text: string): number[] {
    const vector = new Array<number>(this.dimensions).fill(0);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []) {
      let hash = 0x811c9dc5;
      for (let i = 0; i < word.length; i++) {
        hash ^= word.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
      vector[hash % this.dimensions]! += hash & 1 ? 1 : -1;
    }
    if (!vector.some((v) => v !== 0)) vector[0] = 1; // pgvector cosine needs a non-zero vector
    return normalize(vector);
  }

  logActivation(reason: string): void {
    this.logger.warn(`Using FallbackMockProvider: ${reason}`);
  }
}

function lastUserText(messages: ModelMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    return m.content
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join(' ')
      .trim();
  }
  return '';
}
