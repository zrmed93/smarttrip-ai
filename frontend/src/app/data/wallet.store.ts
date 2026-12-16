import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { toErrorMessage } from '../core/api-error';
import { API, DEMO_USER_ID } from '../core/config';
import type { Wallet } from '../core/models';

/** Live Travel Wallet of the demo user. */
@Injectable({ providedIn: 'root' })
export class WalletStore {
  private readonly http = inject(HttpClient);

  private readonly _wallet = signal<Wallet | null>(null);
  private readonly _loading = signal(false);
  private readonly _error = signal<string | null>(null);

  readonly wallet = this._wallet.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();

  async load(): Promise<void> {
    this._loading.set(true);
    this._error.set(null);
    try {
      this._wallet.set(await firstValueFrom(this.http.get<Wallet>(`${API.core}/wallets/${DEMO_USER_ID}`)));
    } catch (err) {
      this._error.set(toErrorMessage(err));
    } finally {
      this._loading.set(false);
    }
  }

  /** After a payment: POST /bookings already returned the new balance, no refetch needed. */
  setBalance(balance: number): void {
    this._wallet.update((w) => (w ? { ...w, balance } : w));
  }
}
