import { Module } from '@nestjs/common';
import { AiModule } from './ai/ai.module.js';
import { ResilienceModule } from './common/circuit-breaker.registry.js';
import { ConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { HealthController } from './health.controller.js';
import { LlmModule } from './llm/llm.module.js';
import { MetricsModule } from './metrics/metrics.module.js';
import { RabbitMqModule } from './rabbitmq/rabbitmq.module.js';
import { TracingModule } from './tracing/tracing.module.js';
import { VectorStoreModule } from './vector-store/vector-store.module.js';

@Module({
  imports: [
    // Global infrastructure
    ConfigModule,
    ResilienceModule, // one circuit breaker per dependency (gemini, booking-service), reported by /health
    MetricsModule, // Prometheus metrics on GET /metrics (outside /api/ai, internal only)
    TracingModule, // flushes OpenTelemetry spans on shutdown (the SDK itself starts in src/instrumentation.ts)
    DatabaseModule, // PostgreSQL ai_db: processed_events, and document_chunks when VECTOR_STORE=pgvector
    VectorStoreModule, // VectorStore strategy: pgvector (default) | qdrant
    LlmModule,
    // Feature modules
    DocumentsModule,
    AiModule,
    RabbitMqModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
