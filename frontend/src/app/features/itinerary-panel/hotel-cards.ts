import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { Hotel, Itinerary } from '../../core/models';
import { TndPipe } from '../../shared/tnd.pipe';

/**
 * The hotel chosen by the itinerary, plus the other hotels in that city for comparison.
 * Alternatives are read-only: the compliance verdict belongs to the chosen hotel (DESIGN.md §11).
 */
@Component({
  selector: 'app-hotel-cards',
  imports: [TndPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="rounded-xl border-2 border-teal-500 bg-white p-4 shadow-sm">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="text-xs font-semibold uppercase tracking-wide text-teal-700">Selected hotel</p>
          <h3 class="mt-0.5 truncate text-base font-semibold text-slate-900">{{ itinerary().hotelName }}</h3>
          <p class="text-xs text-slate-500">{{ itinerary().destination }}</p>
        </div>
        @if (chosen(); as h) {
          <span class="shrink-0 text-sm text-amber-500" [attr.aria-label]="h.stars + ' stars'">{{ stars(h.stars) }}</span>
        }
      </div>

      <div class="mt-3 flex flex-wrap items-end justify-between gap-2">
        <div class="flex flex-wrap gap-1.5">
          @if (chosen(); as h) {
            <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{{ h.pricePerNight | tnd }} / night</span>
            @if (h.freeCancellation) {
              <span class="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">Free cancellation</span>
            } @else {
              <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">Non-refundable</span>
            }
          }
          <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{{ itinerary().nights }} night{{ itinerary().nights === 1 ? '' : 's' }}</span>
        </div>
        <p class="text-right">
          <span class="block text-xs text-slate-500">Hotel total</span>
          <span class="text-xl font-bold tabular-nums text-slate-900">{{ itinerary().totalCostTND | tnd }}</span>
        </p>
      </div>
    </div>

    @if (alternatives().length > 0) {
      <button
        type="button"
        class="mt-2 text-xs font-medium text-teal-700 hover:underline focus-visible:outline-2 focus-visible:outline-teal-600"
        [attr.aria-expanded]="showAlternatives()"
        (click)="showAlternatives.update((v) => !v)"
      >
        {{ showAlternatives() ? 'Hide' : 'Compare' }} {{ alternatives().length }} other hotel{{ alternatives().length === 1 ? '' : 's' }} in
        {{ itinerary().destination }}
      </button>

      @if (showAlternatives()) {
        <ul class="mt-2 grid gap-2 sm:grid-cols-2">
          @for (h of alternatives(); track h.id) {
            <li class="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div class="flex items-start justify-between gap-2">
                <p class="truncate text-sm font-medium text-slate-800">{{ h.name }}</p>
                <span class="shrink-0 text-xs text-amber-500" [attr.aria-label]="h.stars + ' stars'">{{ stars(h.stars) }}</span>
              </div>
              <p class="mt-1 text-xs text-slate-500">
                {{ h.pricePerNight | tnd }} / night · {{ h.freeCancellation ? 'free cancellation' : 'non-refundable' }}
              </p>
              <p class="mt-1 text-xs">
                <span class="font-semibold tabular-nums text-slate-700">{{ h.pricePerNight * itinerary().nights | tnd }}</span>
                @let diff = h.pricePerNight * itinerary().nights - itinerary().totalCostTND;
                <span class="ml-1" [class]="diff > 0 ? 'text-rose-600' : 'text-emerald-600'">
                  ({{ diff > 0 ? '+' : '−' }}{{ (diff < 0 ? -diff : diff) | tnd }})
                </span>
              </p>
            </li>
          }
        </ul>
      }
    }
  `,
})
export class HotelCards {
  readonly itinerary = input.required<Itinerary>();
  readonly hotels = input<Hotel[]>([]);

  protected readonly showAlternatives = signal(false);
  protected readonly chosen = computed(() => this.hotels().find((h) => h.id === this.itinerary().hotelId) ?? null);
  protected readonly alternatives = computed(() =>
    this.hotels()
      .filter((h) => h.id !== this.itinerary().hotelId)
      .sort((a, b) => a.pricePerNight - b.pricePerNight),
  );

  protected stars(count: number): string {
    return '★'.repeat(Math.max(0, Math.min(5, count)));
  }
}
