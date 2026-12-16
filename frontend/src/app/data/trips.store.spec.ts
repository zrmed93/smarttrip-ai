import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, vi } from 'vitest';
import { BRIEFING_MAX_POLLS, BRIEFING_POLL_INTERVAL_MS } from '../core/config';
import type { Booking } from '../core/models';
import { TripsStore } from './trips.store';

const URL = '/api/core/bookings/1';

const booking = (overrides: Partial<Booking> = {}): Booking => ({
  id: 1,
  bookingRef: '5f0c6c1e-0000-4000-8000-000000000001',
  userId: 1,
  hotelId: 4,
  hotelName: 'Hotel Yasmine',
  city: 'Hammamet',
  nights: 3,
  totalCost: 690,
  status: 'CONFIRMED',
  aiBriefing: null,
  aiBriefingReady: false,
  createdAt: '2026-12-16T10:00:00',
  ...overrides,
});
const ready = booking({ aiBriefing: '**Pack light**', aiBriefingReady: true });

describe('TripsStore briefing polling', () => {
  let store: TripsStore;
  let http: HttpTestingController;

  /** Let the next poll fire, answer it, and let the store process the answer. */
  async function poll(response: Booking[]): Promise<void> {
    await vi.advanceTimersByTimeAsync(BRIEFING_POLL_INTERVAL_MS);
    http.expectOne(URL).flush(response);
    await vi.advanceTimersByTimeAsync(0);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    store = TestBed.inject(TripsStore);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  it('polls while a briefing is pending and stops once it is ready', async () => {
    store.add(booking());
    expect(store.pendingCount()).toBe(1);

    await poll([booking()]);
    await poll([ready]);

    expect(store.pendingCount()).toBe(0);
    expect(store.trips()[0]?.aiBriefing).toBe('**Pack light**');
    await vi.advanceTimersByTimeAsync(BRIEFING_POLL_INTERVAL_MS * 3);
    http.expectNone(URL);
  });

  it('does not poll when every trip already has its briefing', async () => {
    store.add(ready);
    await vi.advanceTimersByTimeAsync(BRIEFING_POLL_INTERVAL_MS * 3);
    http.expectNone(URL);
  });

  it('gives up after the poll budget and flags the briefing as delayed', async () => {
    store.add(booking());
    for (let i = 0; i < BRIEFING_MAX_POLLS; i++) await poll([booking()]);

    expect(store.briefingDelayed()).toBe(true);
    await vi.advanceTimersByTimeAsync(BRIEFING_POLL_INTERVAL_MS * 3);
    http.expectNone(URL);
  });

  it('keeps polling through a transient error', async () => {
    store.add(booking());
    await vi.advanceTimersByTimeAsync(BRIEFING_POLL_INTERVAL_MS);
    http.expectOne(URL).flush({ status: 502 }, { status: 502, statusText: 'Bad Gateway' });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.error()).not.toBeNull();

    await poll([ready]);
    expect(store.error()).toBeNull();
    expect(store.pendingCount()).toBe(0);
  });
});
