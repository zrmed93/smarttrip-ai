import { Controller, Get, Inject } from '@nestjs/common';
import type pg from 'pg';
import { CircuitBreakerRegistry } from './common/circuit-breaker.registry.js';
import { PG_POOL } from './database/database.module.js';
import { LLM_PROVIDER, type LLMProviderStrategy } from './llm/llm-provider.strategy.js';
import { AmqpConnection } from './rabbitmq/amqp-connection.service.js';
import { VECTOR_STORE, type VectorStore } from './vector-store/vector-store.js';

/**
 * GET /api/ai/health: liveness + dependency status (used by the Docker healthcheck).
 * An OPEN or HALF_OPEN circuit breaker turns "status" into "degraded" but the endpoint still
 * answers 200: ai-service keeps serving (fallbacks, fast 503s), so it must not be restarted.
 */
@Controller('health')
export class HealthController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LLM_PROVIDER) private readonly llm: LLMProviderStrategy,
    private readonly amqp: AmqpConnection,
    @Inject(VECTOR_STORE) private readonly vectorStore: VectorStore,
    private readonly breakers: CircuitBreakerRegistry,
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
    const circuitBreakers = this.breakers.snapshots();
    const degraded = Object.values(circuitBreakers).some((b) => b.status === 'degraded');
    return {
      status: degraded ? 'degraded' : 'ok',
      llmProvider: this.llm.name,
      database,
      vectorStore: { provider: this.vectorStore.name, status: vectorStoreStatus },
      rabbitmq: this.amqp.isConnected ? 'up' : 'connecting',
      circuitBreakers,
    };
  }
}
