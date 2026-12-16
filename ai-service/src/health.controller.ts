import { Controller, Get, Inject } from '@nestjs/common';
import type pg from 'pg';
import { PG_POOL } from './database/database.module.js';
import { LLM_PROVIDER, type LLMProviderStrategy } from './llm/llm-provider.strategy.js';
import { AmqpConnection } from './rabbitmq/amqp-connection.service.js';
import { VECTOR_STORE, type VectorStore } from './vector-store/vector-store.js';

/** GET /api/ai/health: liveness + dependency status (used by the Docker healthcheck). */
@Controller('health')
export class HealthController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LLM_PROVIDER) private readonly llm: LLMProviderStrategy,
    private readonly amqp: AmqpConnection,
    @Inject(VECTOR_STORE) private readonly vectorStore: VectorStore,
  ) {}

  @Get()
  async health() {
    const [database, vectorStoreStatus] = await Promise.all([
      this.pool.query('SELECT 1').then(
        () => 'up' as const,
        () => 'down' as const,
      ),
      this.vectorStore.isHealthy().then((ok) => (ok ? 'up' : 'down')),
    ]);
    return {
      status: 'ok',
      llmProvider: this.llm.name,
      database,
      vectorStore: { provider: this.vectorStore.name, status: vectorStoreStatus },
      rabbitmq: this.amqp.isConnected ? 'up' : 'connecting',
    };
  }
}
