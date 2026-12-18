import { timingSafeEqual } from 'node:crypto';
import { basename } from 'node:path';
import { stripControlChars } from '../common/prompt-guard.js';

/**
 * Policy-PDF upload hardening (OWASP A04 / A05, LLM04 data poisoning, LLM10 unbounded consumption).
 */

/** Largest accepted PDF. The gateway allows a little more on this route only (multipart overhead). */
export const MAX_PDF_BYTES = 5 * 1024 * 1024;

/** Extracted text kept for embedding (about 400 chunks of 500 chars): bounds embedding cost per upload. */
export const MAX_EXTRACTED_CHARS = 200_000;

const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');

/** True when the bytes really are a PDF: the file must start with the "%PDF-" signature. */
export function hasPdfMagicBytes(buffer: Buffer | undefined): boolean {
  return !!buffer && buffer.length > PDF_MAGIC.length && buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
}

/**
 * Safe display/storage name: no directories, control characters or markup; at most 120 characters,
 * always ending in .pdf. The name is also the re-upload key, so it must stay deterministic.
 */
export function sanitizeFilename(original: string): string {
  const base = basename(stripControlChars(original).replace(/\\/g, '/'));
  const stem = base
    .replace(/\.pdf$/i, '')
    .replace(/[^\p{L}\p{N} ._()-]/gu, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s_]+/, '')
    .trim()
    .slice(0, 116);
  return `${stem || 'document'}.pdf`;
}

/**
 * Text that goes to the embedding model and, later, back into prompts: control and invisible
 * characters stripped, blank runs collapsed, length capped.
 */
export function sanitizeExtractedText(text: string): string {
  return stripControlChars(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .slice(0, MAX_EXTRACTED_CHARS)
    .trim();
}

/** Constant-time comparison of the X-Upload-Key header with the configured key. */
export function uploadKeyMatches(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
