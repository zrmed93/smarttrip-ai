import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { toErrorMessage } from '../core/api-error';
import { API, DEMO_USER_ID } from '../core/config';
import type { BookingConfirmation, BookingRequest, Hotel, Itinerary, ItineraryRequest } from '../core/models';
import { formatTnd } from '../shared/tnd.pipe';
import { TripsStore } from './trips.store';
import { WalletStore } from './wallet.store';

/** Why "Confirm & Pay" is disabled, or null when payment is allowed. Pure, so it is unit-tested. */
export function payBlockReason(itinerary: Itinerary | null, balance: number | null, busy: boolean): string | null {
  if (!itinerary) return 'Generate an itinerary first.';
  if (busy) return 'Please wait…';
  if (itinerary.policyViolationReason) return 'This trip violates the travel policy or budget.';
  if (!itinerary.withinBudget) return 'This trip is over budget.';
  if (balance === null) return 'Wallet balance is not available.';
  if (balance < itinerary.totalCostTND) return `Insufficient wallet balance (${formatTnd(balance)}).`;
  return null;
}

/** Official itinerary (generateObject + Zod on ai-service) and the wallet payment. */
@Injectable({ providedIn: 'root' })
export class ItineraryStore {
  private readonly http = inject(HttpClient);
  private readonly wallet = inject(WalletStore);
  private readonly trips = inject(TripsStore);

  private readonly _cities = signal<string[]>([]);
  private readonly _itinerary = signal<Itinerary | null>(null);
  private readonly _hotels = signal<Hotel[]>([]);
  private readonly _generating = signal(false);
  private readonly _paying = signal(false);
  private readonly _error = signal<string | null>(null);
  private readonly _confirmed = signal<BookingConfirmation | null>(null);

  readonly cities = this._cities.asReadonly();
  readonly itinerary = this._itinerary.asReadonly();
  /** All hotels in the itinerary's city, for the comparison cards. */
  readonly hotels = this._hotels.asReadonly();
  readonly generating = this._generating.asReadonly();
  readonly paying = this._paying.asReadonly();
  readonly error = this._error.asReadonly();
  /** Last successful payment, shown as a success banner. */
  readonly confirmed = this._confirmed.asReadonly();

  readonly compliant = computed(() => {
    const it = this._itinerary();
    return !!it && it.withinBudget && it.policyViolationReason === null;
  });
  readonly payBlockReason = computed(() =>
    payBlockReason(this._itinerary(), this.wallet.wallet()?.balance ?? null, this._paying() || this._generating()),
  );
  readonly canPay = computed(() => this.payBlockReason() === null);

  /** Destination choices come from the hotel inventory, so the user can only pick a bookable city. */
  async loadCities(): Promise<void> {
    try {
      const hotels = await firstValueFrom(this.http.get<Hotel[]>(`${API.core}/hotels`));
      this._cities.set([...new Set(hotels.map((h) => h.city))].sort((a, b) => a.localeCompare(b)));
    } catch (err) {
      this._error.set(toErrorMessage(err));
    }
  }

  async generate(request: ItineraryRequest): Promise<void> {
    this._generating.set(true);
    this._error.set(null);
    this._confirmed.set(null);
    this._itinerary.set(null);
    this._hotels.set([]);
    try {
      const [itinerary, hotels] = await Promise.all([
        firstValueFrom(this.http.post<Itinerary>(`${API.ai}/itinerary`, { ...request, userId: DEMO_USER_ID })),
        // Only for the comparison cards: a failure here must not hide the itinerary.
        firstValueFrom(this.http.get<Hotel[]>(`${API.core}/hotels`, { params: { city: request.destination } })).catch(
          () => [] as Hotel[],
        ),
      ]);
      this._itinerary.set(itinerary);
      this._hotels.set(hotels);
    } catch (err) {
      this._error.set(toErrorMessage(err));
    } finally {
      this._generating.set(false);
    }
  }

  async pay(): Promise<void> {
    const itinerary = this._itinerary();
    if (!itinerary || !this.canPay()) return;

    // The client never sends a price: booking-service computes it from hotelId x nights.
    const body: BookingRequest = { userId: DEMO_USER_ID, hotelId: itinerary.hotelId, nights: itinerary.nights };
    this._paying.set(true);
    this._error.set(null);
    try {
      const confirmation = await firstValueFrom(this.http.post<BookingConfirmation>(`${API.core}/bookings`, body));
      this.wallet.setBalance(confirmation.remainingBalance);
      this.trips.add(confirmation.booking);
      this._confirmed.set(confirmation);
      // Cleared so the same plan cannot be paid twice.
      this._itinerary.set(null);
      this._hotels.set([]);
    } catch (err) {
      this._error.set(paymentError(err));
      // Balance may have changed elsewhere (e.g. another booking): show the real value.
      if (err instanceof HttpErrorResponse && err.status === 422) void this.wallet.load();
    } finally {
      this._paying.set(false);
    }
  }

  dismissConfirmation(): void {
    this._confirmed.set(null);
  }
}

function paymentError(err: unknown): string {
  if (err instanceof HttpErrorResponse && err.status === 422 && err.error && typeof err.error === 'object') {
    const { balance, required } = err.error as { balance?: number; required?: number };
    if (typeof balance === 'number' && typeof required === 'number') {
      return `Insufficient funds: balance ${formatTnd(balance)}, required ${formatTnd(required)}.`;
    }
  }
  return toErrorMessage(err);
}
