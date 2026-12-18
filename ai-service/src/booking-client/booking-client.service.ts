import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { BOOKING_SERVICE_BREAKER, CircuitBreakerRegistry } from '../common/circuit-breaker.registry.js';
import type { DependencyBreaker } from '../common/circuit-breaker.js';
import { REQUEST_ID_HEADER, currentRequestId } from '../common/request-context.js';
import { fetchWithRetry, type RetryOptions } from '../common/retry.js';
import { MetricsService } from '../metrics/metrics.service.js';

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
 * The current X-Request-Id is forwarded, so booking-service logs the same id as the chat turn that
 * called the tool; each call is timed in http_client_requests_seconds{client="booking-service"}.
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
    private readonly metrics: MetricsService,
  ) {
    this.breaker = breakers.register(BOOKING_SERVICE_BREAKER, config.circuitBreakers.bookingService);
  }

  searchHotels(filter: { city?: string; maxPrice?: number } = {}): Promise<Hotel[]> {
    const params = new URLSearchParams();
    if (filter.city) params.set('city', filter.city);
    if (filter.maxPrice !== undefined) params.set('maxPrice', String(filter.maxPrice));
    const query = params.size ? `?${params}` : '';
    return this.get<Hotel[]>(`/api/core/hotels${query}`, '/api/core/hotels');
  }

  getWallet(userId: number): Promise<Wallet> {
    return this.get<Wallet>(`/api/core/wallets/${encodeURIComponent(userId)}`, '/api/core/wallets/{userId}');
  }

  /** @param uriTemplate metric label: the route template, never the concrete URL (bounded cardinality) */
  private get<T>(path: string, uriTemplate: string): Promise<T> {
    const url = `${this.config.bookingService.baseUrl}${path}`;
    const requestId = currentRequestId();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (requestId) headers[REQUEST_ID_HEADER] = requestId;
    // Retries run inside the breaker: one logical call is one sample, and OPEN skips them entirely.
    const call = () =>
      this.breaker.execute(async () => {
        const response = await fetchWithRetry(
          url,
          { headers },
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
    return this.metrics.timeClientCall('booking-service', 'GET', uriTemplate, call);
  }
}
