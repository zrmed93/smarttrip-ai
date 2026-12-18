import { z } from 'zod';
import type { BreakerSettings } from '../common/circuit-breaker.js';

/**
 * Typed, validated configuration read once from process.env at boot.
 * Injected everywhere through the APP_CONFIG token (see ConfigModule).
 */
const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:4200'),
  // Log lines: "text" (Nest's console format) or "json" (one object per line, for a log collector).
  // Both carry the current X-Request-Id.
  LOG_FORMAT: z.enum(['text', 'json']).default('text'),

  // LLM provider strategy: "gemini" (default) or "mock". When "gemini" is requested
  // but no API key is set, the service falls back to the mock provider with a warning.
  LLM_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
  // GEMINI_API_KEY is the documented name; GOOGLE_GENERATIVE_AI_API_KEY (the AI SDK default) still works.
  GEMINI_API_KEY: z.string().optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  GEMINI_CHAT_MODEL: z.string().default('gemini-3.5-flash'),
  // text-embedding-004 was retired by Google; gemini-embedding-001 truncated to
  // 768 dims (Matryoshka) matches the Qdrant collection's vector size.
  GEMINI_EMBEDDING_MODEL: z.string().default('gemini-embedding-001'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(768),
  // Gemini 3.x reasons before answering; the model default (high) adds seconds per call.
  // "default" sends no thinking config (use it for models without thinking levels).
  GEMINI_THINKING_LEVEL: z.enum(['default', 'minimal', 'low', 'medium', 'high']).default('low'),
  // Per LLM call (per step for streamed chat). On timeout chat shows an error, itinerary degrades to its fallback.
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  // AI SDK retries on 429/5xx with backoff; each retry is a silent wait on the free tier.
  LLM_MAX_RETRIES: z.coerce.number().int().min(0).default(1),
  // Upper bound on generated tokens per call (chat step, itinerary, briefing). OWASP LLM10 Unbounded Consumption.
  // Gemini 3.x counts thinking tokens against it, so keep headroom above the visible answer size.
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(65536).default(8192),
  // Chat policy search: when the best excerpt's cosine similarity is below this value, Gemini rephrases
  // the query once and the better of the two searches is kept. 0 disables the rewrite.
  POLICY_REWRITE_BELOW_SIMILARITY: z.coerce.number().min(0).max(1).default(0.6),

  // Policy PDF uploads (OWASP A01 / LLM04 data poisoning): "open" = anyone may upload (frictionless demo,
  // still rate-limited and validated); "key" = POST /documents/upload requires header X-Upload-Key = UPLOAD_API_KEY.
  UPLOAD_MODE: z.enum(['open', 'key']).default('open'),
  UPLOAD_API_KEY: z.string().optional(),

  // PostgreSQL, database-per-service: ai-service owns ai_db (vector chunks, processed_events)
  // and has no credentials for booking_db. Defaults target the docker-compose Postgres on host port 5433.
  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.coerce.number().int().positive().default(5433),
  DB_NAME: z.string().default('ai_db'),
  DB_USER: z.string().default('ai_user'),
  DB_PASSWORD: z.string().default('ai_pass'),

  // Vector store strategy for RAG chunks: "pgvector" (default, PostgreSQL) or "qdrant".
  VECTOR_STORE: z.enum(['pgvector', 'qdrant']).default('pgvector'),
  // Qdrant settings (used only when VECTOR_STORE=qdrant)
  QDRANT_URL: z.string().url().default('http://localhost:6333'),
  QDRANT_API_KEY: z.string().optional(),
  QDRANT_COLLECTION: z.string().default('policy_chunks'),

  // RabbitMQ
  RABBITMQ_HOST: z.string().default('localhost'),
  RABBITMQ_PORT: z.coerce.number().int().positive().default(5672),
  RABBITMQ_USER: z.string().default('smarttrip'),
  RABBITMQ_PASSWORD: z.string().default('smarttrip'),
  RABBITMQ_PREFETCH: z.coerce.number().int().positive().default(2),
  // Topology names: must match booking-service application.yml (smarttrip.messaging.*)
  RABBITMQ_EXCHANGE: z.string().default('smarttrip.events'),
  RABBITMQ_DEAD_LETTER_EXCHANGE: z.string().default('smarttrip.dlx'),
  RABBITMQ_DEAD_LETTER_QUEUE: z.string().default('smarttrip.dlq'),
  RABBITMQ_BOOKING_CONFIRMED_QUEUE: z.string().default('smarttrip.booking.confirmed'),
  RABBITMQ_BOOKING_CONFIRMED_ROUTING_KEY: z.string().default('booking.confirmed'),
  RABBITMQ_BOOKING_BRIEFED_QUEUE: z.string().default('smarttrip.booking.briefed'),
  RABBITMQ_BOOKING_BRIEFED_ROUTING_KEY: z.string().default('booking.briefed'),
  RABBITMQ_PUBLISH_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),

  // booking-service base URL (direct service-to-service call, not through the gateway)
  BOOKING_SERVICE_URL: z.string().url().default('http://localhost:8080'),
  HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),

  // Circuit breakers (one per dependency; retries run inside). A breaker opens when more than
  // ERROR_PERCENT of the calls in the rolling window failed (timeouts, network errors, 429, 5xx),
  // once at least VOLUME_THRESHOLD calls were made; it stays open RESET_TIMEOUT_MS, then lets one trial through.
  BREAKER_ROLLING_WINDOW_MS: z.coerce.number().int().min(1000).default(60000),
  GEMINI_BREAKER_VOLUME_THRESHOLD: z.coerce.number().int().positive().default(5),
  GEMINI_BREAKER_ERROR_PERCENT: z.coerce.number().int().min(1).max(99).default(50),
  GEMINI_BREAKER_RESET_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  BOOKING_BREAKER_VOLUME_THRESHOLD: z.coerce.number().int().positive().default(5),
  BOOKING_BREAKER_ERROR_PERCENT: z.coerce.number().int().min(1).max(99).default(50),
  BOOKING_BREAKER_RESET_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),

  DEMO_USER_ID: z.coerce.number().int().positive().default(1),
});

export type AppConfig = {
  port: number;
  corsOrigins: string[];
  logFormat: 'text' | 'json';
  llm: {
    provider: 'gemini' | 'mock';
    apiKey: string | undefined;
    chatModel: string;
    embeddingModel: string;
    embeddingDimensions: number;
    thinkingLevel: 'default' | 'minimal' | 'low' | 'medium' | 'high';
    timeoutMs: number;
    maxRetries: number;
    maxOutputTokens: number;
  };
  uploads: { mode: 'open' | 'key'; apiKey: string | undefined };
  /** Policy retrieval: a search whose best match scores below rewriteBelowSimilarity is retried once with a rephrased query (0 = off). */
  rag: { rewriteBelowSimilarity: number };
  db: { host: string; port: number; database: string; user: string; password: string };
  vectorStore: {
    provider: 'pgvector' | 'qdrant';
    qdrant: { url: string; apiKey: string | undefined; collection: string };
  };
  rabbitmq: {
    url: string;
    prefetch: number;
    publishTimeoutMs: number;
    exchange: string;
    deadLetterExchange: string;
    deadLetterQueue: string;
    /** x-delivery-limit of the quorum event queues (QUORUM_DELIVERY_LIMIT). */
    deliveryLimit: number;
    /** Consumed: booking-service -> ai-service. */
    bookingConfirmed: EventRoute;
    /** Published: ai-service -> booking-service. */
    bookingBriefed: EventRoute;
  };
  bookingService: { baseUrl: string; timeoutMs: number };
  circuitBreakers: { gemini: BreakerSettings; bookingService: BreakerSettings };
  demoUserId: number;
};

/** One event type: its routing key, its durable queue and the routing key used when it is dead-lettered. */
export interface EventRoute {
  routingKey: string;
  queue: string;
  deadLetterRoutingKey: string;
}

const route = (routingKey: string, queue: string): EventRoute => ({
  routingKey,
  queue,
  deadLetterRoutingKey: `${routingKey}.dead`,
});

/**
 * Every queue is a quorum queue (x-queue-type = quorum, Raft-replicated). A message redelivered this many
 * times (the consumer crashed or lost its connection before acking) is dead-lettered instead of looping.
 * Part of the queue arguments, so it is not an env var: it must equal booking-service
 * smarttrip.messaging.delivery-limit, or RabbitMQ rejects the second declaration with PRECONDITION_FAILED.
 */
export const QUORUM_DELIVERY_LIMIT = 10;

export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const e = parsed.data;
  const apiKey = e.GEMINI_API_KEY?.trim() || e.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || undefined;
  const uploadApiKey = e.UPLOAD_API_KEY?.trim() || undefined;
  if (e.UPLOAD_MODE === 'key' && (!uploadApiKey || uploadApiKey.length < 16)) {
    throw new Error('Invalid environment configuration: UPLOAD_MODE=key requires UPLOAD_API_KEY (at least 16 characters)');
  }

  return {
    port: e.PORT,
    logFormat: e.LOG_FORMAT,
    corsOrigins: e.CORS_ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean),
    llm: {
      provider: e.LLM_PROVIDER,
      apiKey,
      chatModel: e.GEMINI_CHAT_MODEL,
      embeddingModel: e.GEMINI_EMBEDDING_MODEL,
      embeddingDimensions: e.EMBEDDING_DIMENSIONS,
      thinkingLevel: e.GEMINI_THINKING_LEVEL,
      timeoutMs: e.LLM_TIMEOUT_MS,
      maxRetries: e.LLM_MAX_RETRIES,
      maxOutputTokens: e.LLM_MAX_OUTPUT_TOKENS,
    },
    uploads: { mode: e.UPLOAD_MODE, apiKey: uploadApiKey },
    rag: { rewriteBelowSimilarity: e.POLICY_REWRITE_BELOW_SIMILARITY },
    db: {
      host: e.DB_HOST,
      port: e.DB_PORT,
      database: e.DB_NAME,
      user: e.DB_USER,
      password: e.DB_PASSWORD,
    },
    vectorStore: {
      provider: e.VECTOR_STORE,
      qdrant: {
        url: e.QDRANT_URL.replace(/\/+$/, ''),
        apiKey: e.QDRANT_API_KEY?.trim() || undefined,
        collection: e.QDRANT_COLLECTION,
      },
    },
    rabbitmq: {
      url: `amqp://${encodeURIComponent(e.RABBITMQ_USER)}:${encodeURIComponent(e.RABBITMQ_PASSWORD)}@${e.RABBITMQ_HOST}:${e.RABBITMQ_PORT}`,
      prefetch: e.RABBITMQ_PREFETCH,
      publishTimeoutMs: e.RABBITMQ_PUBLISH_TIMEOUT_MS,
      // Topology must match booking-service RabbitMqConfig exactly (same queue arguments),
      // otherwise RabbitMQ answers PRECONDITION_FAILED on declaration.
      exchange: e.RABBITMQ_EXCHANGE,
      deadLetterExchange: e.RABBITMQ_DEAD_LETTER_EXCHANGE,
      deadLetterQueue: e.RABBITMQ_DEAD_LETTER_QUEUE,
      deliveryLimit: QUORUM_DELIVERY_LIMIT,
      bookingConfirmed: route(e.RABBITMQ_BOOKING_CONFIRMED_ROUTING_KEY, e.RABBITMQ_BOOKING_CONFIRMED_QUEUE),
      bookingBriefed: route(e.RABBITMQ_BOOKING_BRIEFED_ROUTING_KEY, e.RABBITMQ_BOOKING_BRIEFED_QUEUE),
    },
    bookingService: {
      baseUrl: e.BOOKING_SERVICE_URL.replace(/\/+$/, ''),
      timeoutMs: e.HTTP_TIMEOUT_MS,
    },
    circuitBreakers: {
      gemini: {
        volumeThreshold: e.GEMINI_BREAKER_VOLUME_THRESHOLD,
        errorThresholdPercentage: e.GEMINI_BREAKER_ERROR_PERCENT,
        resetTimeoutMs: e.GEMINI_BREAKER_RESET_TIMEOUT_MS,
        rollingWindowMs: e.BREAKER_ROLLING_WINDOW_MS,
      },
      bookingService: {
        volumeThreshold: e.BOOKING_BREAKER_VOLUME_THRESHOLD,
        errorThresholdPercentage: e.BOOKING_BREAKER_ERROR_PERCENT,
        resetTimeoutMs: e.BOOKING_BREAKER_RESET_TIMEOUT_MS,
        rollingWindowMs: e.BREAKER_ROLLING_WINDOW_MS,
      },
    },
    demoUserId: e.DEMO_USER_ID,
  };
}
