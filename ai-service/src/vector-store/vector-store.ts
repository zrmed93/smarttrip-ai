/**
 * Strategy Pattern for the RAG vector store (same approach as LLMProviderStrategy).
 *
 * Implementations:
 *  - PgVectorStore  (default): PostgreSQL + pgvector, table document_chunks. One database,
 *                              atomic per-document replacement in a single SQL transaction.
 *  - QdrantVectorStore:        dedicated Qdrant vector database, collection policy_chunks.
 *                              Scales vector search independently of transactional data.
 *
 * Selected once by VECTOR_STORE=pgvector|qdrant in VectorStoreModule and injected with
 * @Inject(VECTOR_STORE); DocumentsService never knows which backend it talks to.
 */
export const VECTOR_STORE = Symbol('VECTOR_STORE');

export interface PolicyChunkMatch {
  filename: string;
  content: string;
  /** Cosine similarity in [-1, 1], rounded to 3 decimals. */
  similarity: number;
}

export interface VectorStore {
  /** Backend id, e.g. "pgvector" or "qdrant". */
  readonly name: string;

  /** Creates the collection / table and indexes when missing (idempotent). */
  init(): Promise<void>;

  /**
   * Replaces every chunk of a document with the given chunks and vectors.
   * Returns how many chunks the document had before.
   */
  replaceDocument(filename: string, chunks: string[], vectors: number[][]): Promise<number>;

  /** Top-k cosine-similarity search. */
  search(vector: number[], limit: number): Promise<PolicyChunkMatch[]>;

  /** Stored documents with their chunk counts, sorted by filename. */
  listDocuments(): Promise<Array<{ filename: string; chunks: number }>>;

  isHealthy(): Promise<boolean>;
}

/** Shared guard for both implementations. */
export function assertSameLength(chunks: string[], vectors: number[][]): void {
  if (chunks.length !== vectors.length) {
    throw new Error(`Vector count mismatch: ${vectors.length} vectors for ${chunks.length} chunks`);
  }
}

/** Memoises an async initialiser, resetting on failure so the next call retries. */
export function once(fn: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | null = null;
  return () => {
    pending ??= fn().catch((err: unknown) => {
      pending = null;
      throw err;
    });
    return pending;
  };
}
