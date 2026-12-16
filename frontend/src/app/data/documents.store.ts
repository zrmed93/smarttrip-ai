import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { toErrorMessage } from '../core/api-error';
import { API, MAX_PDF_BYTES } from '../core/config';
import type { PolicyDocument, UploadResult } from '../core/models';

/** Travel-policy PDFs ingested into the RAG vector store. */
@Injectable({ providedIn: 'root' })
export class DocumentsStore {
  private readonly http = inject(HttpClient);

  private readonly _documents = signal<PolicyDocument[]>([]);
  private readonly _uploading = signal(false);
  private readonly _lastUpload = signal<UploadResult | null>(null);
  private readonly _error = signal<string | null>(null);

  readonly documents = this._documents.asReadonly();
  readonly uploading = this._uploading.asReadonly();
  readonly lastUpload = this._lastUpload.asReadonly();
  readonly error = this._error.asReadonly();

  async load(): Promise<void> {
    try {
      this._documents.set(await firstValueFrom(this.http.get<PolicyDocument[]>(`${API.ai}/documents`)));
    } catch (err) {
      this._error.set(toErrorMessage(err));
    }
  }

  async upload(file: File): Promise<void> {
    const problem = validatePdf(file);
    if (problem) {
      this._error.set(problem);
      return;
    }

    const form = new FormData();
    form.append('file', file, file.name);
    this._uploading.set(true);
    this._error.set(null);
    this._lastUpload.set(null);
    try {
      this._lastUpload.set(await firstValueFrom(this.http.post<UploadResult>(`${API.ai}/documents/upload`, form)));
      await this.load();
    } catch (err) {
      this._error.set(toErrorMessage(err));
    } finally {
      this._uploading.set(false);
    }
  }
}

/** Same rules as ai-service, checked first so the user gets instant feedback. */
export function validatePdf(file: File): string | null {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) return 'Only PDF files are accepted.';
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_PDF_BYTES) return `The file is larger than ${MAX_PDF_BYTES / 1024 / 1024} MB.`;
  return null;
}
