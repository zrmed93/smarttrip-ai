import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { QdrantClient } from '@qdrant/js-client-rest';
import { withRetry } from '../common/retry.js';
import { assertSameLength, once, type PolicyChunkMatch, type VectorStore } from './vector-store.js';

/** Payload stored with every vector in the Qdrant collection. */
interface PolicyChunkPayload {
  filename: string;
  chunkIndex: number;
  content: string;
}

const UPSERT_BATCH = 128;

/**
 * Qdrant implementation: a dedicated vector database (polyglot persistence).
 * Collection: one Cosine vector per chunk, payload { filename, chunkIndex, content },
 * payload indexes on filename (keyword) and chunkIndex (integer).
 */
export class QdrantVectorStore implements VectorStore {
  readonly name = 'qdrant';
  private readonly logger = new Logger(QdrantVectorStore.name);
  private readonly client: QdrantClient;
  readonly init: () => Promise<void>;

  constructor(
    private readonly options: { url: string; apiKey: string | undefined; collection: string; dimensions: number },
  ) {
    this.client = new QdrantClient({
      url: options.url,
      apiKey: options.apiKey,
      // Qdrant server and client minor versions may drift in local setups; don't fail on it.
      checkCompatibility: false,
    });
    this.init = once(() => withRetry(() => this.createCollection(), { maxAttempts: 3, baseDelayMs: 500 }));
  }

  private get collection(): string {
    return this.options.collection;
  }

  /**
   * Point ids are derived from (filename, chunkIndex), so a re-upload overwrites chunks in place,
   * then only the surplus tail is deleted. Not a transaction, but readers never see the
   * document disappear mid-ingestion.
   */
  async replaceDocument(filename: string, chunks: string[], vectors: number[][]): Promise<number> {
    assertSameLength(chunks, vectors);
    await this.init();
    const byFile = { must: [{ key: 'filename', match: { value: filename } }] };
    const { count: previous } = await this.client.count(this.collection, { filter: byFile, exact: true });

    for (let offset = 0; offset < chunks.length; offset += UPSERT_BATCH) {
      const points = chunks.slice(offset, offset + UPSERT_BATCH).map((content, i) => {
        const chunkIndex = offset + i;
        const payload: PolicyChunkPayload = { filename, chunkIndex, content };
        return { id: pointId(filename, chunkIndex), vector: vectors[chunkIndex]!, payload: { ...payload } };
      });
      await this.client.upsert(this.collection, { wait: true, points });
    }

    if (previous > chunks.length) {
      await this.client.delete(this.collection, {
        wait: true,
        filter: { must: [...byFile.must, { key: 'chunkIndex', range: { gte: chunks.length } }] },
      });
    }
    return previous;
  }

  async search(vector: number[], limit: number): Promise<PolicyChunkMatch[]> {
    await this.init();
    const { points } = await this.client.query(this.collection, { query: vector, limit, with_payload: true });
    return points.map((p) => {
      const payload = p.payload as unknown as PolicyChunkPayload;
      return { filename: payload.filename, content: payload.content, similarity: Math.round(p.score * 1000) / 1000 };
    });
  }

  /** Uses Qdrant's facet API on the indexed "filename" field. */
  async listDocuments(): Promise<Array<{ filename: string; chunks: number }>> {
    await this.init();
    const { hits } = await this.client.facet(this.collection, { key: 'filename', limit: 1000, exact: true });
    return hits
      .map((h) => ({ filename: String(h.value), chunks: h.count }))
      .sort((a, b) => a.filename.localeCompare(b.filename));
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.client.collectionExists(this.collection);
      return true;
    } catch {
      return false;
    }
  }

  private async createCollection(): Promise<void> {
    const size = this.options.dimensions;
    const { exists } = await this.client.collectionExists(this.collection);
    if (!exists) {
      await this.client.createCollection(this.collection, { vectors: { size, distance: 'Cosine' } });
      this.logger.log(`Created Qdrant collection "${this.collection}" (${size}d, Cosine)`);
    } else {
      const info = await this.client.getCollection(this.collection);
      const vectors = info.config.params.vectors;
      const existing = vectors && 'size' in vectors ? Number(vectors.size) : undefined;
      if (existing !== undefined && existing !== size) {
        throw new Error(`Qdrant collection "${this.collection}" has ${existing}d vectors but EMBEDDING_DIMENSIONS=${size}`);
      }
    }
    // No-ops when the indexes already exist.
    await this.client.createPayloadIndex(this.collection, { field_name: 'filename', field_schema: 'keyword', wait: true });
    await this.client.createPayloadIndex(this.collection, { field_name: 'chunkIndex', field_schema: 'integer', wait: true });
    this.logger.log(`Qdrant store ready (collection "${this.collection}" at ${this.options.url})`);
  }
}

/** Deterministic name-based UUID (SHA-1) for a document chunk, so re-uploads overwrite in place. */
function pointId(filename: string, chunkIndex: number): string {
  const hex = createHash('sha1').update(`${filename}\u0000${chunkIndex}`).digest('hex');
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
