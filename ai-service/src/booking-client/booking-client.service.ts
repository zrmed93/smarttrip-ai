import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { BOOKING_SERVICE_BREAKER, CircuitBreakerRegistry } from '../common/circuit-breaker.registry.js';
import type { DependencyBreaker } from '../common/circuit-breaker.js';
import { fetchWithRetry, type RetryOptions } from '../common/retry.js';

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
 * Typed HTTP client for booking-service (/api/core/*). Every call goes through the
 * "booking-service" circuit breaker, and inside it fetchWithRetry: 3 attempts with exponential
 * backoff, 4xx (e.g. 404) fail fast. While the breaker is OPEN calls reject at once with
 * CircuitOpenError (chat tools: "temporarily unavailable" result; HTTP endpoints: 503).
 */
@Injectable()
export class BookingClientService {
  private readonly logger = new Logger(BookingClientService.name);

  private readonly breaker: DependencyBreaker;
  /** Retry policy applied inside the breaker (tests shorten the delays). */
  readonly retryPolicy: Required<Pick<RetryOptions, 'maxAttempts' | 'baseDelayMs'>> = { maxAttempts: 3, baseDelayMs: 250 };

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    breakers: CircuitBreakerRegistry,
  ) {
    this.breaker = breakers.register(BOOKING_SERVICE_BREAKER, config.circuitBreakers.bookingService);
  }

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

  private get<T>(path: string): Promise<T> {
    const url = `${this.config.bookingService.baseUrl}${path}`;
    // Retries run inside the breaker: one logical call is one sample, and OPEN skips them entirely.
    return this.breaker.execute(async () => {
      const response = await fetchWithRetry(
        url,
        { headers: { Accept: 'application/json' } },
        {
          ...this.retryPolicy,
          timeoutMs: this.config.bookingService.timeoutMs,
          onRetry: (error, attempt, delay) =>
            this.logger.warn(
              `GET ${path} attempt ${attempt} failed (${error instanceof Error ? error.message : error}); retrying in ${delay}ms`,
            ),
        },
      );
      return (await response.json()) as T;
    });
  }
}
