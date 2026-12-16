import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DocumentsStore } from '../../data/documents.store';

@Component({
  selector: 'app-policy-uploader',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="policy-title">
      <h2 id="policy-title" class="text-sm font-semibold text-slate-900">Travel Policy (PDF)</h2>
      <p class="mt-1 text-xs text-slate-500">Upload your company policy: the AI checks every plan against it.</p>

      <label
        class="mt-3 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition focus-within:ring-2 focus-within:ring-teal-500"
        [class]="
          dragging()
            ? 'border-teal-500 bg-teal-50'
            : 'border-slate-300 bg-slate-50 hover:border-teal-400 hover:bg-teal-50/40'
        "
        [class.pointer-events-none]="store.uploading()"
        (dragover)="onDragOver($event)"
        (dragleave)="dragging.set(false)"
        (drop)="onDrop($event)"
      >
        <input type="file" accept="application/pdf,.pdf" class="sr-only" (change)="onPick($event)" [disabled]="store.uploading()" />
        @if (store.uploading()) {
          <span class="inline-block size-6 animate-spin rounded-full border-2 border-teal-600 border-t-transparent" aria-hidden="true"></span>
          <span class="mt-2 text-sm text-slate-600">Parsing, chunking & embedding…</span>
        } @else {
          <span class="text-2xl" aria-hidden="true">📄</span>
          <span class="mt-1 text-sm font-medium text-slate-700">Drop a PDF or <span class="text-teal-700 underline">browse</span></span>
          <span class="text-xs text-slate-400">Max 20 MB · re-uploading a file replaces it</span>
        }
      </label>

      <div aria-live="polite">
        @if (store.lastUpload(); as r) {
          <div class="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
            <p class="font-semibold">✓ {{ r.filename }}</p>
            <p class="mt-0.5">
              <strong class="tabular-nums">{{ r.chunks }}</strong> chunks from {{ r.pages }} page{{ r.pages === 1 ? '' : 's' }}
              ({{ r.characters }} characters)
              @if (r.replacedChunks > 0) {
                · replaced {{ r.replacedChunks }} previous chunks
              }
            </p>
            <p class="mt-0.5 text-emerald-700">Embedded with {{ r.embeddingProvider }} · stored in {{ r.vectorStore }}</p>
          </div>
        }
        @if (store.error(); as error) {
          <p class="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800" role="alert">⚠ {{ error }}</p>
        }
      </div>

      @if (store.documents().length > 0) {
        <h3 class="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Indexed policies</h3>
        <ul class="mt-2 space-y-1">
          @for (doc of store.documents(); track doc.filename) {
            <li class="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-xs">
              <span class="truncate text-slate-700" [title]="doc.filename">{{ doc.filename }}</span>
              <span class="shrink-0 rounded-full bg-slate-200 px-2 py-0.5 tabular-nums text-slate-600">{{ doc.chunks }} chunks</span>
            </li>
          }
        </ul>
      }
    </section>
  `,
})
export class PolicyUploader {
  protected readonly store = inject(DocumentsStore);
  protected readonly dragging = signal(false);

  constructor() {
    void this.store.load();
  }

  protected onPick(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-selecting the same file to re-upload it
    if (file) void this.store.upload(file);
  }

  protected onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(true);
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file && !this.store.uploading()) void this.store.upload(file);
  }
}
