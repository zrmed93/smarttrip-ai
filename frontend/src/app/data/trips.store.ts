import { DOCUMENT } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { toErrorMessage } from '../core/api-error';
import { API, BRIEFING_MAX_POLLS, BRIEFING_POLL_INTERVAL_MS, DEMO_USER_ID } from '../core/config';
import type { Booking } from '../core/models';

/** A trip is waiting for its briefing until ai-service has handled booking.confirmed. */
export const isBriefingPending = (trip: Booking): boolean => trip.status === 'CONFIRMED' && !trip.aiBriefingReady;

/**
 * "My Trips". There is no push channel from the backend, so the store polls
 * GET /bookings/{userId} only while some trip is still waiting for its AI briefing,
 * and gives up after BRIEFING_MAX_POLLS (the event may have been dead-lettered).
 */
@Injectable({ providedIn: 'root' })
export class TripsStore {
  private readonly http = inject(HttpClient);
  private readonly document = inject(DOCUMENT);

  private readonly _trips = signal<Booking[]>([]);
  private readonly _loading = signal(false);
  private readonly _error = signal<string | null>(null);
  private readonly _briefingDelayed = signal(false);

  readonly trips = this._trips.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();
  /** True once polling gave up while trips were still pending. */
  readonly briefingDelayed = this._briefingDelayed.asReadonly();
  readonly pendingCount = computed(() => this._trips().filter(isBriefingPending).length);

  private timer: ReturnType<typeof setTimeout> | null = null;
  private polls = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.clearTimer());
  }

  /** Initial load and the manual refresh button: also restarts polling if needed. */
  async load(): Promise<void> {
    this._loading.set(true);
    try {
      await this.fetch();
    } finally {
      this._loading.set(false);
    }
    this.startPolling();
  }

  /** A booking was just paid: show it immediately and wait for its briefing. */
  add(booking: Booking): void {
    this._trips.update((trips) => [booking, ...trips.filter((t) => t.id !== booking.id)]);
    this.startPolling();
  }

  private startPolling(): void {
    this.polls = 0;
    this._briefingDelayed.set(false);
    this.scheduleNext();
  }

  private scheduleNext(): void {
    this.clearTimer();
    if (this.pendingCount() === 0) return;
    if (this.polls >= BRIEFING_MAX_POLLS) {
      this._briefingDelayed.set(true);
      return;
    }
    this.timer = setTimeout(() => void this.tick(), BRIEFING_POLL_INTERVAL_MS);
  }

  private async tick(): Promise<void> {
    this.timer = null;
    // Background tab: skip this round without using up the poll budget.
    if (this.document.visibilityState !== 'hidden') {
      this.polls++;
      await this.fetch();
    }
    this.scheduleNext();
  }

  private async fetch(): Promise<void> {
    try {
      this._trips.set(await firstValueFrom(this.http.get<Booking[]>(`${API.core}/bookings/${DEMO_USER_ID}`)));
      this._error.set(null);
    } catch (err) {
      this._error.set(toErrorMessage(err));
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
