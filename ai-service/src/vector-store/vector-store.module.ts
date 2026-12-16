import { Global, Logger, Module } from '@nestjs/common';
import type pg from 'pg';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PG_POOL } from '../database/database.module.js';
import { PgVectorStore } from './pgvector-vector-store.js';
import { QdrantVectorStore } from './qdrant-vector-store.js';
import { VECTOR_STORE, type VectorStore } from './vector-store.js';

/**
 * Vector-store strategy selection lives here and only here (VECTOR_STORE=pgvector|qdrant).
 * Consumers inject VECTOR_STORE and depend on the VectorStore interface only.
 */
@Global()
@Module({
  providers: [
    {
      provide: VECTOR_STORE,
      inject: [APP_CONFIG, PG_POOL],
      useFactory: (config: AppConfig, pool: pg.Pool): VectorStore => {
        const logger = new Logger('VectorStoreModule');
        const dimensions = config.llm.embeddingDimensions;

        const store: VectorStore =
          config.vectorStore.provider === 'qdrant'
            ? new QdrantVectorStore({ ...config.vectorStore.qdrant, dimensions })
            : new PgVectorStore(pool, dimensions);
        logger.log(`Vector store strategy: ${store.name} (${dimensions}d)`);

        // Prepare schema/collection in the background: the API starts even if the store is still
        // booting, and init() retries on first use.
        store.init().catch((err: unknown) =>
          logger.warn(`${store.name} not ready yet (${err instanceof Error ? err.message : err}); will retry on first use`),
        );
        return store;
      },
    },
  ],
  exports: [VECTOR_STORE],
})
export class VectorStoreModule {}
