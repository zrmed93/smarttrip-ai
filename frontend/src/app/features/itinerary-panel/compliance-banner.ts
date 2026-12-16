import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { Itinerary } from '../../core/models';
import { TndPipe } from '../../shared/tnd.pipe';

/** Green when the trip is within budget and policy, red with the server's reason otherwise. */
@Component({
  selector: 'app-compliance-banner',
  imports: [TndPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (compliant()) {
      <div class="flex gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4" role="status">
        <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white" aria-hidden="true">✓</span>
        <div>
          <p class="text-sm font-semibold text-emerald-900">Within budget and travel policy</p>
          <p class="text-xs text-emerald-800">
            {{ itinerary().totalCostTND | tnd }} for {{ itinerary().nights }} night{{ itinerary().nights === 1 ? '' : 's' }} at
            {{ itinerary().hotelName }}. Ready to pay with your wallet.
          </p>
        </div>
      </div>
    } @else {
      <div class="flex gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4" role="alert">
        <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-rose-500 text-white" aria-hidden="true">!</span>
        <div>
          <p class="text-sm font-semibold text-rose-900">
            {{ itinerary().withinBudget ? 'Travel policy violation' : 'Over budget' }}
          </p>
          <p class="text-xs text-rose-800">{{ itinerary().policyViolationReason ?? 'This trip exceeds the available budget.' }}</p>
          <p class="mt-1 text-xs text-rose-700">Try fewer nights, a higher budget or another destination.</p>
        </div>
      </div>
    }
  `,
})
export class ComplianceBanner {
  readonly itinerary = input.required<Itinerary>();
  protected readonly compliant = computed(() => this.itinerary().withinBudget && this.itinerary().policyViolationReason === null);
}
