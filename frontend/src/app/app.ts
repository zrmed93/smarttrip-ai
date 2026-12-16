import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { API } from './core/config';
import type { AiHealth } from './core/models';
import { ChatPanel } from './features/chat-panel/chat-panel';
import { ItineraryPanel } from './features/itinerary-panel/itinerary-panel';
import { PolicyUploader } from './features/policy-uploader/policy-uploader';
import { TripsList } from './features/trips-list/trips-list';
import { WalletCard } from './features/wallet-card/wallet-card';

@Component({
  selector: 'app-root',
  imports: [WalletCard, PolicyUploader, TripsList, ChatPanel, ItineraryPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app.html',
})
export class App {
  /** Which LLM strategy ai-service is running (Gemini or the offline FallbackMockProvider). */
  protected readonly health = httpResource<AiHealth>(() => `${API.ai}/health`);
  protected readonly provider = computed(() => {
    if (this.health.error()) return { label: 'AI service offline', tone: 'bg-rose-100 text-rose-800' };
    const name = this.health.hasValue() ? this.health.value().llmProvider : null;
    if (!name) return { label: 'Connecting…', tone: 'bg-slate-100 text-slate-600' };
    if (name === 'mock') return { label: 'Offline demo mode', tone: 'bg-amber-100 text-amber-800' };
    return { label: name.replace(/^gemini:/, 'Gemini · '), tone: 'bg-teal-100 text-teal-800' };
  });
}
