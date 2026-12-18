import { BadRequestException, Inject, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { PDFParse } from 'pdf-parse';
import { stripControlChars } from '../common/prompt-guard.js';
import { LLM_PROVIDER, type LLMProviderStrategy } from '../llm/llm-provider.strategy.js';
import { VECTOR_STORE, type PolicyChunkMatch, type VectorStore } from '../vector-store/vector-store.js';
import { chunkText } from './text-chunker.js';
import { MAX_EXTRACTED_CHARS, sanitizeExtractedText } from './upload-validation.js';

export const CHUNK_SIZE = 500;
export const CHUNK_OVERLAP = 50;

export interface UploadResult {
  filename: string;
  pages: number;
  characters: number;
  chunks: number;
  replacedChunks: number;
  embeddingProvider: string;
  vectorStore: string;
}

export type PolicyMatch = PolicyChunkMatch;

/** RAG pipeline: PDF -> text -> 500/50 chunks -> embeddings -> VectorStore (pgvector or Qdrant). */
@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    @Inject(VECTOR_STORE) private readonly vectorStore: VectorStore,
    @Inject(LLM_PROVIDER) private readonly llm: LLMProviderStrategy,
  ) {}

  async ingestPdf(filename: string, buffer: Buffer): Promise<UploadResult> {
    const extracted = await this.extractText(buffer);
    const pages = extracted.pages;
    // Control/invisible characters stripped and length capped before anything is embedded (OWASP LLM01 / LLM10).
    const text = sanitizeExtractedText(extracted.text);
    if (extracted.text.length > MAX_EXTRACTED_CHARS) {
      this.logger.warn(`"${filename}": extracted text truncated to ${MAX_EXTRACTED_CHARS} characters`);
    }
    const chunks = chunkText(text, CHUNK_SIZE, CHUNK_OVERLAP);
    if (chunks.length === 0) {
      throw new UnprocessableEntityException('No extractable text found in the PDF (is it a scanned image?)');
    }

    const embeddings = await this.llm.embed(chunks, 'document');
    // Re-uploading the same file replaces its chunks (idempotent ingestion).
    const replacedChunks = await this.vectorStore.replaceDocument(filename, chunks, embeddings);

    this.logger.log(`Ingested "${filename}": ${pages} pages, ${chunks.length} chunks (previously ${replacedChunks})`);
    return {
      filename,
      pages,
      characters: text.length,
      chunks: chunks.length,
      replacedChunks,
      embeddingProvider: this.llm.name,
      vectorStore: this.vectorStore.name,
    };
  }

  /** Cosine-similarity search over uploaded policy documents. */
  async searchPolicy(query: string, limit = 4): Promise<PolicyMatch[]> {
    const trimmed = stripControlChars(query).trim().slice(0, 500);
    if (!trimmed) return [];
    const [embedding] = await this.llm.embed([trimmed], 'query');
    return this.vectorStore.search(embedding!, limit);
  }

  listDocuments(): Promise<Array<{ filename: string; chunks: number }>> {
    return this.vectorStore.listDocuments();
  }

  private async extractText(buffer: Buffer): Promise<{ text: string; pages: number }> {
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    try {
      const result = await parser.getText();
      return { text: result.text, pages: result.total };
    } catch (error) {
      this.logger.warn(`PDF parsing failed: ${error instanceof Error ? error.message : error}`);
      throw new BadRequestException('Could not parse the PDF (corrupted, encrypted or unsupported file)');
    } finally {
      await parser.destroy().catch(() => undefined);
    }
  }
}
