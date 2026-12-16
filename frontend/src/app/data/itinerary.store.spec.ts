import type { Itinerary } from '../core/models';
import { payBlockReason } from './itinerary.store';

const itinerary = (overrides: Partial<Itinerary> = {}): Itinerary => ({
  destination: 'Hammamet',
  hotelId: 4,
  hotelName: 'Hotel Yasmine',
  nights: 3,
  totalCostTND: 690,
  withinBudget: true,
  policyViolationReason: null,
  days: [],
  ...overrides,
});

describe('payBlockReason (Confirm & Pay rules)', () => {
  it('allows a compliant trip the wallet can afford', () => {
    expect(payBlockReason(itinerary(), 1500, false)).toBeNull();
    expect(payBlockReason(itinerary(), 690, false)).toBeNull();
  });

  it('blocks without an itinerary or while busy', () => {
    expect(payBlockReason(null, 1500, false)).not.toBeNull();
    expect(payBlockReason(itinerary(), 1500, true)).not.toBeNull();
  });

  it('blocks policy violations and over-budget trips', () => {
    expect(payBlockReason(itinerary({ policyViolationReason: 'Above the 250 TND/night cap' }), 1500, false)).toContain('policy');
    expect(payBlockReason(itinerary({ withinBudget: false }), 1500, false)).toContain('over budget');
  });

  it('blocks when the balance is unknown or too low', () => {
    expect(payBlockReason(itinerary(), null, false)).toContain('not available');
    expect(payBlockReason(itinerary(), 689.99, false)).toContain('Insufficient');
  });
});
