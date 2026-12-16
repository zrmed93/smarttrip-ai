import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { fetchWithRetry } from '../common/retry.js';

/** Mirrors booking-service HotelResponse DTO. */
export interface Hotel {
  id: number;
  name: string;
  city: string;
  stars: number;
  pricePerNight: number;
  freeCancellation: boolean;
}

/** Mirrors booking-service WalletResponse DTO. */
export interface Wallet {
  userId: number;
  fullName: string;
  balance: number;
  currency: string;
}

/**
 * Typed HTTP client for booking-service (/api/core/*). Every call goes through
 * fetchWithRetry: 3 attempts with exponential backoff, 4xx (e.g. 404) fail fast.
 */
@Injectable()
export class BookingClientService {
  private readonly logger = new Logger(BookingClientService.name);

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  searchHotels(filter: { city?: string; maxPrice?: number } = {}): Promise<Hotel[]> {
    const params = new URLSearchParams();
    if (filter.city) params.set('city', filter.city);
    if (filter.maxPrice !== undefined) params.set('maxPrice', String(filter.maxPrice));
    const query = params.size ? `?${params}` : '';
    return this.get<Hotel[]>(`/api/core/hotels${query}`);
  }

  getWallet(userId: number): Promise<Wallet> {
    return this.get<Wallet>(`/api/core/wallets/${encodeURIComponent(userId)}`);
  }

  private async get<T>(path: string): Promise<T> {
    const url = `${this.config.bookingService.baseUrl}${path}`;
    const response = await fetchWithRetry(
      url,
      { headers: { Accept: 'application/json' } },
      {
        maxAttempts: 3,
        baseDelayMs: 250,
        timeoutMs: this.config.bookingService.timeoutMs,
        onRetry: (error, attempt, delay) =>
          this.logger.warn(
            `GET ${path} attempt ${attempt} failed (${error instanceof Error ? error.message : error}); retrying in ${delay}ms`,
          ),
      },
    );
    return (await response.json()) as T;
  }
}
