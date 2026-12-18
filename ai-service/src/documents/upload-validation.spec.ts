import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { UnauthorizedException, UnsupportedMediaTypeException, type ExecutionContext } from '@nestjs/common';
import { loadConfig } from '../config/app-config.js';
import { DocumentsController } from './documents.controller.js';
import type { DocumentsService } from './documents.service.js';
import { UploadKeyGuard } from './upload-key.guard.js';
import {
  hasPdfMagicBytes,
  MAX_EXTRACTED_CHARS,
  MAX_PDF_BYTES,
  sanitizeExtractedText,
  sanitizeFilename,
  uploadKeyMatches,
} from './upload-validation.js';

const pdf = (body = 'content') => Buffer.from(`%PDF-1.7\n${body}`);
const file = (buffer: Buffer, originalname = 'policy.pdf') =>
  ({ buffer, originalname, mimetype: 'application/pdf', size: buffer.length }) as Express.Multer.File;

describe('upload validation', () => {
  it('limits uploads to 5 MB', () => {
    assert.equal(MAX_PDF_BYTES, 5 * 1024 * 1024);
  });

  it('accepts real PDF bytes and rejects renamed files', () => {
    assert.equal(hasPdfMagicBytes(pdf()), true);
    assert.equal(hasPdfMagicBytes(Buffer.from('MZ\x90\x00 windows executable')), false);
    assert.equal(hasPdfMagicBytes(Buffer.from('<html><script>alert(1)</script>')), false);
    assert.equal(hasPdfMagicBytes(Buffer.from(' %PDF-1.7')), false); // signature must be at offset 0
    assert.equal(hasPdfMagicBytes(Buffer.from('%PDF-')), false); // signature alone is not a document
    assert.equal(hasPdfMagicBytes(undefined), false);
  });

  it('sanitises filenames: no paths, markup or control characters, always .pdf', () => {
    assert.equal(sanitizeFilename('Corporate_Travel_Policy_2026.pdf'), 'Corporate_Travel_Policy_2026.pdf');
    assert.equal(sanitizeFilename('../../etc/passwd.pdf'), 'passwd.pdf');
    assert.equal(sanitizeFilename('C:\\Windows\\evil.PDF'), 'evil.pdf');
    assert.equal(sanitizeFilename('<img src=x onerror=alert(1)>.pdf'), 'img src_x onerror_alert(1)_.pdf');
    assert.equal(sanitizeFilename('Politique de voyage été.pdf'), 'Politique de voyage été.pdf');
    assert.equal(sanitizeFilename('\u0000\u202E.pdf'), 'document.pdf');
    assert.ok(sanitizeFilename(`${'a'.repeat(500)}.pdf`).length <= 120);
  });

  it('strips control characters from extracted text and caps its length', () => {
    assert.equal(sanitizeExtractedText('Max\u0000 250 TND\u200B per night\n\n\n\nApproval'), 'Max 250 TND per night\n\nApproval');
    assert.equal(sanitizeExtractedText('x'.repeat(MAX_EXTRACTED_CHARS + 100)).length, MAX_EXTRACTED_CHARS);
  });

  it('compares upload keys in constant time and rejects missing or wrong keys', () => {
    const key = 'k'.repeat(32);
    assert.equal(uploadKeyMatches(key, key), true);
    assert.equal(uploadKeyMatches(`${key}x`, key), false);
    assert.equal(uploadKeyMatches('wrong', key), false);
    assert.equal(uploadKeyMatches(undefined, key), false);
  });
});

describe('DocumentsController upload', () => {
  const ingested: string[] = [];
  const documents = {
    ingestPdf: async (filename: string) => {
      ingested.push(filename);
      return { filename } as never;
    },
  } as unknown as DocumentsService;
  const controller = new DocumentsController(documents);

  it('rejects a file that only pretends to be a PDF (415) without parsing it', () => {
    assert.throws(() => controller.upload(file(Buffer.from('not a pdf'), 'fake.pdf')), UnsupportedMediaTypeException);
    assert.equal(ingested.length, 0);
  });

  it('ingests a real PDF under its sanitised name', async () => {
    await controller.upload(file(pdf(), '../secret/Policy.pdf'));
    assert.deepEqual(ingested, ['Policy.pdf']);
  });
});

describe('UploadKeyGuard', () => {
  const key = 'upload-key-0123456789abcdef';
  const context = (headers: Record<string, string>) =>
    ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) }) as unknown as ExecutionContext;

  it('lets everyone upload in open mode (demo default)', () => {
    assert.equal(new UploadKeyGuard(loadConfig({})).canActivate(context({})), true);
  });

  it('requires the X-Upload-Key header in key mode', () => {
    const guard = new UploadKeyGuard(loadConfig({ UPLOAD_MODE: 'key', UPLOAD_API_KEY: key }));
    assert.equal(guard.canActivate(context({ 'x-upload-key': key })), true);
    assert.throws(() => guard.canActivate(context({})), UnauthorizedException);
    assert.throws(() => guard.canActivate(context({ 'x-upload-key': 'guess' })), UnauthorizedException);
  });
});
