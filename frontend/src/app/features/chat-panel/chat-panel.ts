import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, signal, viewChild } from '@angular/core';
import { Chat } from '@ai-sdk/angular';
import { DefaultChatTransport, type UIMessage } from 'ai';
import { toErrorMessage } from '../../core/api-error';
import { API, DEMO_USER_ID } from '../../core/config';
import { newRequestId } from '../../core/request-id';
import { MarkdownPipe } from '../../shared/markdown.pipe';

type Part = UIMessage['parts'][number];

interface ToolChip {
  label: string;
  state: 'running' | 'done' | 'error';
}

const SUGGESTIONS = [
  "What's our hotel price cap per night?",
  'Find a hotel in Djerba under 250 TND',
  'Can I afford 3 nights in Hammamet?',
];

/** Friendly label for a tool call streamed by ai-service (searchHotels, getWalletBalance, searchTravelPolicy). */
export function describeToolPart(part: Part): ToolChip | null {
  if (!part.type.startsWith('tool-')) return null;
  const p = part as { type: string; state?: string; input?: Record<string, unknown> };
  const input = p.input ?? {};
  const state: ToolChip['state'] =
    p.state === 'output-available' ? 'done' : p.state === 'output-error' || p.state === 'output-denied' ? 'error' : 'running';

  switch (p.type.slice('tool-'.length)) {
    case 'searchHotels': {
      const city = typeof input['city'] === 'string' && input['city'] ? ` in ${input['city']}` : '';
      const max = typeof input['maxPrice'] === 'number' ? ` ≤ ${input['maxPrice']} TND/night` : '';
      return { label: `Hotels${city}${max}`, state };
    }
    case 'getWalletBalance':
      return { label: 'Wallet balance', state };
    case 'searchTravelPolicy': {
      const query = typeof input['query'] === 'string' ? `: “${truncate(input['query'], 40)}”` : '';
      return { label: `Travel policy${query}`, state };
    }
    default:
      return { label: p.type.slice('tool-'.length), state };
  }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

@Component({
  selector: 'app-chat-panel',
  imports: [MarkdownPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="flex h-[560px] flex-col rounded-2xl border border-slate-200 bg-white shadow-sm" aria-labelledby="chat-title">
      <header class="flex items-center justify-between border-b border-slate-100 px-5 py-3">
        <div>
          <h2 id="chat-title" class="text-sm font-semibold text-slate-900">AI Policy & Travel Chat</h2>
          <p class="text-xs text-slate-500">Searches hotels, your wallet and the travel policy for you.</p>
        </div>
        @if (chat.messages.length > 0 && !busy()) {
          <button type="button" class="rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-100" (click)="clear()">Clear</button>
        }
      </header>

      <div #log class="flex-1 space-y-4 overflow-y-auto px-5 py-4" aria-live="polite" aria-relevant="additions text">
        @for (message of chat.messages; track message.id) {
          @if (message.role === 'user') {
            <div class="flex justify-end">
              <div class="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-teal-600 px-4 py-2 text-sm text-white">{{ textOf(message) }}</div>
            </div>
          } @else if (message.role === 'assistant') {
            <div class="flex gap-2">
              <div class="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-teal-100 text-sm" aria-hidden="true">✈</div>
              <div class="min-w-0 max-w-[85%] space-y-2">
                @for (part of message.parts; track $index) {
                  @if (part.type === 'text') {
                    <div class="md rounded-2xl rounded-tl-sm bg-slate-100 px-4 py-2 text-slate-800" [innerHTML]="part.text | markdown"></div>
                  } @else if (toolChip(part); as chip) {
                    <span
                      class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs"
                      [class]="
                        chip.state === 'done'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : chip.state === 'error'
                            ? 'border-rose-200 bg-rose-50 text-rose-800'
                            : 'border-slate-200 bg-white text-slate-600'
                      "
                    >
                      @if (chip.state === 'running') {
                        <span class="inline-block size-3 animate-spin rounded-full border-2 border-slate-400 border-t-transparent" aria-hidden="true"></span>
                      } @else {
                        <span aria-hidden="true">{{ chip.state === 'done' ? '✓' : '⚠' }}</span>
                      }
                      🔎 {{ chip.label }}
                    </span>
                  }
                }
              </div>
            </div>
          }
        } @empty {
          <div class="flex h-full flex-col items-center justify-center text-center">
            <p class="text-3xl" aria-hidden="true">🧳</p>
            <p class="mt-2 text-sm font-medium text-slate-700">Ask about hotels, your budget or the travel policy</p>
            <div class="mt-4 flex flex-wrap justify-center gap-2">
              @for (s of suggestions; track s) {
                <button
                  type="button"
                  class="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 hover:border-teal-400 hover:bg-teal-50 focus-visible:outline-2 focus-visible:outline-teal-600"
                  (click)="send(s)"
                >
                  {{ s }}
                </button>
              }
            </div>
          </div>
        }

        @if (chat.status === 'submitted') {
          <div class="flex items-center gap-2 text-xs text-slate-500">
            <span class="flex gap-1" aria-hidden="true">
              <span class="size-1.5 animate-bounce rounded-full bg-slate-400"></span>
              <span class="size-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:150ms]"></span>
              <span class="size-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:300ms]"></span>
            </span>
            Thinking…
          </div>
        }
      </div>

      @if (chat.error; as error) {
        <div class="mx-5 mb-2 flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800" role="alert">
          <span>⚠ {{ errorText(error) }}</span>
          <span class="flex shrink-0 gap-1">
            <button type="button" class="rounded px-2 py-0.5 font-medium hover:bg-rose-100" (click)="retry()">Retry</button>
            <button type="button" class="rounded px-2 py-0.5 hover:bg-rose-100" (click)="chat.clearError()" aria-label="Dismiss error">✕</button>
          </span>
        </div>
      }

      <form class="flex gap-2 border-t border-slate-100 p-3" (submit)="$event.preventDefault(); send()">
        <label for="chat-input" class="sr-only">Message</label>
        <input
          id="chat-input"
          type="text"
          autocomplete="off"
          maxlength="2000"
          class="min-w-0 flex-1 rounded-xl border border-slate-300 px-4 py-2 text-sm placeholder:text-slate-400 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/30"
          placeholder="e.g. Is a 4-star hotel in Sousse within policy?"
          [value]="input()"
          (input)="input.set($any($event.target).value)"
        />
        @if (busy()) {
          <button type="button" class="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100" (click)="chat.stop()">
            ■ Stop
          </button>
        } @else {
          <button
            type="submit"
            class="rounded-xl bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-50"
            [disabled]="!input().trim()"
          >
            Send
          </button>
        }
      </form>
    </section>
  `,
})
export class ChatPanel {
  /** Vercel AI SDK chat: messages/status/error are signals, so it works zoneless. */
  protected readonly chat = new Chat({
    transport: new DefaultChatTransport({
      api: `${API.ai}/chat`,
      body: { userId: DEMO_USER_ID },
      headers: () => ({ 'X-Request-Id': newRequestId() }),
    }),
  });

  protected readonly input = signal('');
  protected readonly suggestions = SUGGESTIONS;
  protected readonly busy = computed(() => this.chat.status === 'submitted' || this.chat.status === 'streaming');
  protected readonly toolChip = describeToolPart;

  private readonly log = viewChild.required<ElementRef<HTMLElement>>('log');

  constructor() {
    // Keep the newest tokens in view while the answer streams in.
    afterRenderEffect(() => {
      void this.chat.messages;
      void this.chat.status;
      const el = this.log().nativeElement;
      el.scrollTop = el.scrollHeight;
    });
  }

  protected send(text?: string): void {
    const message = (text ?? this.input()).trim();
    if (!message || this.busy()) return;
    this.input.set('');
    void this.chat.sendMessage({ text: message });
  }

  protected retry(): void {
    this.chat.clearError();
    void this.chat.regenerate();
  }

  protected clear(): void {
    this.chat.messages = [];
    this.chat.clearError();
  }

  protected textOf(message: UIMessage): string {
    return message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
  }

  protected errorText(error: Error): string {
    return toErrorMessage(error);
  }
}
