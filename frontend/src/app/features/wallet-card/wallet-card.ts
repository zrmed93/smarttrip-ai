import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { WalletStore } from '../../data/wallet.store';
import { TndPipe } from '../../shared/tnd.pipe';

@Component({
  selector: 'app-wallet-card',
  imports: [TndPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="relative overflow-hidden rounded-2xl bg-gradient-to-br from-teal-600 to-teal-800 p-5 text-white shadow-md"
      aria-labelledby="wallet-title"
    >
      <div class="absolute -right-8 -top-8 size-32 rounded-full bg-white/10" aria-hidden="true"></div>
      <div class="relative flex items-start justify-between">
        <div>
          <h2 id="wallet-title" class="text-xs font-semibold uppercase tracking-wider text-teal-100">Travel Wallet</h2>
          <p class="mt-1 text-sm text-teal-50">{{ store.wallet()?.fullName ?? 'Demo user' }}</p>
        </div>
        <button
          type="button"
          class="rounded-lg p-1.5 text-teal-100 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50"
          [disabled]="store.loading()"
          (click)="store.load()"
          aria-label="Refresh wallet balance"
          title="Refresh"
        >
          <span [class.animate-spin]="store.loading()" class="inline-block" aria-hidden="true">↻</span>
        </button>
      </div>

      <div class="relative mt-4" aria-live="polite">
        @if (store.wallet(); as wallet) {
          <p class="text-3xl font-bold tabular-nums tracking-tight">
            {{ wallet.balance | tnd: false }} <span class="text-lg font-semibold text-teal-100">{{ wallet.currency }}</span>
          </p>
          <p class="mt-1 text-xs text-teal-100">Available balance · user #{{ wallet.userId }}</p>
        } @else if (store.error(); as error) {
          <p class="text-sm text-rose-100">⚠ {{ error }}</p>
        } @else {
          <div class="h-9 w-40 animate-pulse rounded bg-white/20"></div>
        }
      </div>
    </section>
  `,
})
export class WalletCard {
  protected readonly store = inject(WalletStore);

  constructor() {
    void this.store.load();
  }
}
