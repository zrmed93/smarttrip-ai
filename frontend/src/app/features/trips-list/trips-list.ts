import { DatePipe, SlicePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { Booking } from '../../core/models';
import { TripsStore, isBriefingPending } from '../../data/trips.store';
import { MarkdownPipe } from '../../shared/markdown.pipe';
import { TndPipe } from '../../shared/tnd.pipe';

@Component({
  selector: 'app-trips-list',
  imports: [DatePipe, SlicePipe, TndPipe, MarkdownPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="trips-title">
      <div class="flex items-center justify-between">
        <h2 id="trips-title" class="text-sm font-semibold text-slate-900">
          My Trips
          @if (store.trips().length > 0) {
            <span class="ml-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">{{ store.trips().length }}</span>
          }
        </h2>
        <button
          type="button"
          class="rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-teal-600 disabled:opacity-50"
          [disabled]="store.loading()"
          (click)="store.load()"
          aria-label="Refresh trips"
        >
          <span [class.animate-spin]="store.loading()" class="inline-block" aria-hidden="true">↻</span> Refresh
        </button>
      </div>

      @if (store.error(); as error) {
        <p class="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800" role="alert">⚠ {{ error }}</p>
      }

      <ul class="mt-3 space-y-2" aria-live="polite">
        @for (trip of store.trips(); track trip.id) {
          <li class="rounded-xl border border-slate-200 p-3">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="truncate text-sm font-medium text-slate-900">{{ trip.hotelName }}</p>
                <p class="text-xs text-slate-500">
                  {{ trip.city }} · {{ trip.nights }} night{{ trip.nights === 1 ? '' : 's' }} · {{ trip.createdAt | date: 'MMM d, HH:mm' }}
                </p>
              </div>
              <p class="shrink-0 text-sm font-semibold tabular-nums text-slate-800">{{ trip.totalCost | tnd }}</p>
            </div>

            <div class="mt-2 flex items-center justify-between gap-2">
              <code class="text-[11px] text-slate-400" [title]="trip.bookingRef">#{{ trip.bookingRef | slice: 0 : 8 }}</code>
              @if (trip.status === 'CANCELLED') {
                <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">Cancelled</span>
              } @else if (trip.aiBriefingReady) {
                <button
                  type="button"
                  class="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800 hover:bg-emerald-200 focus-visible:outline-2 focus-visible:outline-emerald-600"
                  [attr.aria-expanded]="expanded() === trip.id"
                  (click)="toggle(trip)"
                >
                  ✨ AI Briefing {{ expanded() === trip.id ? '▴' : '▾' }}
                </button>
              } @else if (store.briefingDelayed() && pending(trip)) {
                <span class="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-600" title="The briefing worker has not answered yet. Use Refresh to check again.">
                  ⌛ Briefing delayed
                </span>
              } @else {
                <span class="animate-pulse rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800">⏳ Briefing pending</span>
              }
            </div>

            @if (expanded() === trip.id && trip.aiBriefing) {
              <div class="md mt-3 rounded-lg bg-emerald-50/60 p-3 text-slate-700" [innerHTML]="trip.aiBriefing | markdown"></div>
            }
          </li>
        } @empty {
          @if (!store.loading()) {
            <li class="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
              No trips yet. Generate an itinerary and pay with your wallet.
            </li>
          }
        }
      </ul>
    </section>
  `,
})
export class TripsList {
  protected readonly store = inject(TripsStore);
  protected readonly expanded = signal<number | null>(null);
  protected readonly pending = isBriefingPending;

  constructor() {
    void this.store.load();
  }

  protected toggle(trip: Booking): void {
    this.expanded.update((id) => (id === trip.id ? null : trip.id));
  }
}
