import { Logger } from '@nestjs/common';
import type pg from 'pg';
import { withRetry } from '../common/retry.js';
import { assertSameLength, once, type PolicyChunkMatch, type VectorStore } from './vector-store.js';

const INSERT_BATCH = 100;

/** Serialises an embedding for a pgvector parameter: '[0.1,0.2,...]' (cast with ::vector in SQL). */
const toPgVector = (embedding: number[]): string => `[${embedding.join(',')}]`;

/**
 * PostgreSQL + pgvector implementation (default).
 * ai-service owns its table: init() creates the extension, document_chunks and its HNSW index
 * when missing, so db/init.sql stays limited to booking-service's transactional schema.
 */
export class PgVectorStore implements VectorStore {
  readonly name = 'pgvector';
  private readonly logger = new Logger(PgVectorStore.name);
  readonly init: () => Promise<void>;

  constructor(
    private readonly pool: pg.Pool,
    private readonly dimensions: number,
  ) {
    this.init = once(() => withRetry(() => this.createSchema(), { maxAttempts: 3, baseDelayMs: 500 }));
  }

  /** Atomic: readers see either the old or the new version of the document, never a mix. */
  async replaceDocument(filename: string, chunks: string[], vectors: number[][]): Promise<number> {
    assertSameLength(chunks, vectors);
    await this.init();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const removed = await client.query('DELETE FROM document_chunks WHERE filename = $1', [filename]);
      for (let offset = 0; offset < chunks.length; offset += INSERT_BATCH) {
        const values: string[] = [];
        const params: unknown[] = [];
        chunks.slice(offset, offset + INSERT_BATCH).forEach((content, i) => {
          const p = params.length;
          values.push(`($${p + 1}, $${p + 2}, $${p + 3}::vector)`);
          params.push(filename, content, toPgVector(vectors[offset + i]!));
        });
        await client.query(`INSERT INTO document_chunks (filename, content, embedding) VALUES ${values.join(', ')}`, params);
      }
      await client.query('COMMIT');
      return removed.rowCount ?? 0;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async search(vector: number[], limit: number): Promise<PolicyChunkMatch[]> {
    await this.init();
    const { rows } = await this.pool.query<{ filename: string; content: string; similarity: number }>(
      `SELECT filename, content, 1 - (embedding <=> $1::vector) AS similarity
         FROM document_chunks
        ORDER BY embedding <=> $1::vector
        LIMIT $2`,
      [toPgVector(vector), limit],
    );
    return rows.map((r) => ({ ...r, similarity: Math.round(Number(r.similarity) * 1000) / 1000 }));
  }

  async listDocuments(): Promise<Array<{ filename: string; chunks: number }>> {
    await this.init();
    const { rows } = await this.pool.query<{ filename: string; chunks: string }>(
      'SELECT filename, COUNT(*) AS chunks FROM document_chunks GROUP BY filename ORDER BY filename',
    );
    return rows.map((r) => ({ filename: r.filename, chunks: Number(r.chunks) }));
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  private async createSchema(): Promise<void> {
    await this.pool.query('CREATE EXTENSION IF NOT EXISTS vector');
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS document_chunks (
        id        SERIAL PRIMARY KEY,
        filename  TEXT                     NOT NULL,
        content   TEXT                     NOT NULL,
        embedding vector(${this.dimensions}) NOT NULL
      )`);
    await this.pool.query(
      'CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding ON document_chunks USING hnsw (embedding vector_cosine_ops)',
    );
    await this.pool.query('CREATE INDEX IF NOT EXISTS idx_document_chunks_filename ON document_chunks (filename)');

    // For the vector type, atttypmod holds the declared dimension count.
    const { rows } = await this.pool.query<{ dims: number }>(
      `SELECT atttypmod AS dims FROM pg_attribute
        WHERE attrelid = 'document_chunks'::regclass AND attname = 'embedding'`,
    );
    const existing = rows[0]?.dims;
    if (existing !== undefined && existing > 0 && existing !== this.dimensions) {
      throw new Error(`document_chunks.embedding is vector(${existing}) but EMBEDDING_DIMENSIONS=${this.dimensions}`);
    }
    this.logger.log(`pgvector store ready (document_chunks, vector(${this.dimensions}), HNSW cosine)`);
  }
}
