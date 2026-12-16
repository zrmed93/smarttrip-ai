import { z } from 'zod';

/**
 * Typed, validated configuration read once from process.env at boot.
 * Injected everywhere through the APP_CONFIG token (see ConfigModule).
 */
const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:4200'),

  // LLM provider strategy: "gemini" (default) or "mock". When "gemini" is requested
  // but no API key is set, the service falls back to the mock provider with a warning.
  LLM_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  GEMINI_CHAT_MODEL: z.string().default('gemini-2.5-flash'),
  // text-embedding-004 was retired by Google; gemini-embedding-001 truncated to
  // 768 dims (Matryoshka) matches the Qdrant collection's vector size.
  GEMINI_EMBEDDING_MODEL: z.string().default('gemini-embedding-001'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(768),

  // PostgreSQL (same variable names as booking-service / docker-compose)
  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.coerce.number().int().positive().default(5433),
  POSTGRES_DB: z.string().default('smarttrip'),
  POSTGRES_USER: z.string().default('smarttrip'),
  POSTGRES_PASSWORD: z.string().default('smarttrip'),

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

  // booking-service base URL (direct service-to-service call, not through the gateway)
  BOOKING_SERVICE_URL: z.string().url().default('http://localhost:8080'),
  HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),

  DEMO_USER_ID: z.coerce.number().int().positive().default(1),
});

export type AppConfig = {
  port: number;
  corsOrigins: string[];
  llm: {
    provider: 'gemini' | 'mock';
    apiKey: string | undefined;
    chatModel: string;
    embeddingModel: string;
    embeddingDimensions: number;
  };
  db: { host: string; port: number; database: string; user: string; password: string };
  vectorStore: {
    provider: 'pgvector' | 'qdrant';
    qdrant: { url: string; apiKey: string | undefined; collection: string };
  };
  rabbitmq: {
    url: string;
    prefetch: number;
    exchange: string;
    routingKey: string;
    queue: string;
    deadLetterExchange: string;
    deadLetterRoutingKey: string;
    deadLetterQueue: string;
  };
  bookingService: { baseUrl: string; timeoutMs: number };
  demoUserId: number;
};

export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const e = parsed.data;
  const apiKey = e.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || undefined;

  return {
    port: e.PORT,
    corsOrigins: e.CORS_ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean),
    llm: {
      provider: e.LLM_PROVIDER,
      apiKey,
      chatModel: e.GEMINI_CHAT_MODEL,
      embeddingModel: e.GEMINI_EMBEDDING_MODEL,
      embeddingDimensions: e.EMBEDDING_DIMENSIONS,
    },
    db: {
      host: e.DB_HOST,
      port: e.DB_PORT,
      database: e.POSTGRES_DB,
      user: e.POSTGRES_USER,
      password: e.POSTGRES_PASSWORD,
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
      // Topology must match booking-service RabbitMqConfig exactly (same queue arguments),
      // otherwise RabbitMQ answers PRECONDITION_FAILED on declaration.
      exchange: 'smarttrip.events',
      routingKey: 'booking.confirmed',
      queue: 'smarttrip.booking.confirmed',
      deadLetterExchange: 'smarttrip.dlx',
      deadLetterRoutingKey: 'booking.confirmed.dead',
      deadLetterQueue: 'smarttrip.dlq',
    },
    bookingService: {
      baseUrl: e.BOOKING_SERVICE_URL.replace(/\/+$/, ''),
      timeoutMs: e.HTTP_TIMEOUT_MS,
    },
    demoUserId: e.DEMO_USER_ID,
  };
}
