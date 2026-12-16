import { SlicePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import type { ItineraryRequest } from '../../core/models';
import { ItineraryStore } from '../../data/itinerary.store';
import { WalletStore } from '../../data/wallet.store';
import { TndPipe } from '../../shared/tnd.pipe';
import { ComplianceBanner } from './compliance-banner';
import { DaySchedule } from './day-schedule';
import { HotelCards } from './hotel-cards';

@Component({
  selector: 'app-itinerary-panel',
  imports: [ComplianceBanner, HotelCards, DaySchedule, TndPipe, SlicePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="itinerary-title">
      <h2 id="itinerary-title" class="text-sm font-semibold text-slate-900">Official Itinerary</h2>
      <p class="mt-1 text-xs text-slate-500">A structured plan checked against your wallet and the travel policy.</p>

      <form class="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" (submit)="$event.preventDefault(); generate()">
        <label class="text-xs font-medium text-slate-600">
          Destination
          <select
            class="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/30"
            [value]="destination()"
            (change)="destination.set($any($event.target).value)"
          >
            @for (city of store.cities(); track city) {
              <option [value]="city">{{ city }}</option>
            } @empty {
              <option value="">Loading cities…</option>
            }
          </select>
        </label>
        <label class="text-xs font-medium text-slate-600">
          Nights
          <input
            type="number"
            min="1"
            max="30"
            class="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/30"
            [value]="nights()"
            (input)="nights.set(+$any($event.target).value)"
          />
        </label>
        <label class="text-xs font-medium text-slate-600">
          Budget (TND, optional)
          <input
            type="number"
            min="1"
            step="10"
            placeholder="Wallet balance"
            class="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/30"
            [value]="budget()"
            (input)="budget.set($any($event.target).value)"
          />
        </label>
        <label class="text-xs font-medium text-slate-600 sm:col-span-2 lg:col-span-1">
          Preferences (optional)
          <input
            type="text"
            maxlength="500"
            placeholder="beach, museums, halal food…"
            class="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/30"
            [value]="preferences()"
            (input)="preferences.set($any($event.target).value)"
          />
        </label>
        <div class="sm:col-span-2 lg:col-span-4">
          @if (formError(); as e) {
            <p class="mb-2 text-xs text-rose-700" role="alert">{{ e }}</p>
          }
          <button
            type="submit"
            class="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
            [disabled]="store.generating() || store.paying() || !destination()"
          >
            @if (store.generating()) {
              <span class="mr-2 inline-block size-4 animate-spin rounded-full border-2 border-white border-t-transparent align-[-3px]" aria-hidden="true"></span>
              Planning your trip…
            } @else {
              ✨ Generate Official Itinerary
            }
          </button>
        </div>
      </form>

      <div class="mt-4 space-y-4" aria-live="polite">
        @if (store.confirmed(); as c) {
          <div class="flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4" role="status">
            <div class="text-sm text-emerald-900">
              <p class="font-semibold">🎉 Booked {{ c.booking.hotelName }} · ref #{{ c.booking.bookingRef | slice: 0 : 8 }}</p>
              <p class="mt-0.5 text-xs">
                Paid {{ c.booking.totalCost | tnd }} · remaining balance {{ c.remainingBalance | tnd }}. Your AI packing & travel briefing is being
                prepared in My Trips.
              </p>
            </div>
            <button type="button" class="text-emerald-700 hover:text-emerald-900" (click)="store.dismissConfirmation()" aria-label="Dismiss">✕</button>
          </div>
        }

        @if (store.error(); as error) {
          <p class="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800" role="alert">⚠ {{ error }}</p>
        }

        @if (store.generating()) {
          <div class="space-y-3" aria-hidden="true">
            <div class="h-16 animate-pulse rounded-xl bg-slate-100"></div>
            <div class="h-28 animate-pulse rounded-xl bg-slate-100"></div>
            <div class="h-40 animate-pulse rounded-xl bg-slate-100"></div>
          </div>
        } @else if (store.itinerary(); as it) {
          <app-compliance-banner [itinerary]="it" />
          <app-hotel-cards [itinerary]="it" [hotels]="store.hotels()" />

          <div>
            <h3 class="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Day-by-day schedule</h3>
            <app-day-schedule [days]="it.days" />
          </div>

          <div class="rounded-xl bg-slate-50 p-4">
            <div class="flex items-center justify-between text-sm">
              <span class="text-slate-600">Charged to wallet now</span>
              <span class="font-bold tabular-nums text-slate-900">{{ it.totalCostTND | tnd }}</span>
            </div>
            @if (wallet.wallet(); as w) {
              <div class="mt-1 flex items-center justify-between text-xs text-slate-500">
                <span>Balance after payment</span>
                <span class="tabular-nums" [class.text-rose-600]="w.balance < it.totalCostTND">{{ w.balance - it.totalCostTND | tnd }}</span>
              </div>
            }
            <button
              type="button"
              class="mt-3 w-full rounded-xl bg-teal-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-teal-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:bg-slate-300"
              [disabled]="!store.canPay()"
              [attr.aria-describedby]="store.payBlockReason() ? 'pay-block-reason' : null"
              (click)="store.pay()"
            >
              @if (store.paying()) {
                <span class="mr-2 inline-block size-4 animate-spin rounded-full border-2 border-white border-t-transparent align-[-3px]" aria-hidden="true"></span>
                Processing payment…
              } @else {
                💳 Confirm & Pay {{ it.totalCostTND | tnd }} with Wallet
              }
            </button>
            @if (store.payBlockReason(); as reason) {
              @if (!store.paying()) {
                <p id="pay-block-reason" class="mt-2 text-center text-xs text-slate-500">{{ reason }}</p>
              }
            }
          </div>
        }
      </div>
    </section>
  `,
})
export class ItineraryPanel {
  protected readonly store = inject(ItineraryStore);
  protected readonly wallet = inject(WalletStore);

  protected readonly destination = signal('');
  protected readonly nights = signal(3);
  protected readonly budget = signal('');
  protected readonly preferences = signal('');
  protected readonly formError = signal<string | null>(null);

  constructor() {
    void this.store.loadCities();
    // Default to the first bookable city once the list arrives.
    effect(() => {
      const cities = this.store.cities();
      if (!this.destination() && cities.length > 0) this.destination.set(cities[0]!);
    });
  }

  protected generate(): void {
    const nights = this.nights();
    if (!Number.isInteger(nights) || nights < 1 || nights > 30) {
      this.formError.set('Nights must be a whole number between 1 and 30.');
      return;
    }
    const budgetText = this.budget().trim();
    const budgetTND = budgetText === '' ? undefined : Number(budgetText);
    if (budgetTND !== undefined && (!Number.isFinite(budgetTND) || budgetTND <= 0)) {
      this.formError.set('Budget must be a positive amount in TND.');
      return;
    }
    this.formError.set(null);

    const request: ItineraryRequest = { destination: this.destination(), nights };
    if (budgetTND !== undefined) request.budgetTND = budgetTND;
    const preferences = this.preferences().trim();
    if (preferences) request.preferences = preferences;
    void this.store.generate(request);
  }
}
