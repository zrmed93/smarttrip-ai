/**
 * Retry / resilience helpers.
 *
 *  - withRetry():      generic async retry with exponential backoff + jitter.
 *  - fetchWithRetry(): fetch() wrapper used for every HTTP call to booking-service.
 *                      Retries network errors, timeouts, 429 and 5xx; never retries other 4xx.
 */

export interface RetryOptions {
  /** Total attempts including the first one. Default 3. */
  maxAttempts?: number;
  /** Delay before the 2nd attempt; doubles each time (200ms, 400ms, 800ms, ...). Default 200. */
  baseDelayMs?: number;
  /** Upper bound for a single backoff delay. Default 5000. */
  maxDelayMs?: number;
  /** Decide whether an error is worth retrying. Default: always. */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  /** Hook for logging. */
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function backoffDelay(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exponential = baseDelayMs * 2 ** (attempt - 1);
  const jitter = Math.random() * baseDelayMs * 0.5;
  return Math.min(maxDelayMs, Math.round(exponential + jitter));
}

export async function withRetry<T>(fn: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const { maxAttempts = 3, baseDelayMs = 200, maxDelayMs = 5000, shouldRetry = () => true, onRetry } = options;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !shouldRetry(error, attempt)) break;
      const delay = backoffDelay(attempt, baseDelayMs, maxDelayMs);
      onRetry?.(error, attempt, delay);
      await sleep(delay);
    }
  }
  throw lastError;
}

/** Thrown by fetchWithRetry for non-2xx responses, so callers can map status codes. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`HTTP ${status} from ${url}${body ? `: ${body.slice(0, 300)}` : ''}`);
    this.name = 'HttpError';
  }

  get retryable(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

export interface FetchWithRetryOptions extends RetryOptions {
  /** Per-attempt timeout. Default 5000ms. */
  timeoutMs?: number;
}

/**
 * fetch() with a per-attempt timeout and exponential-backoff retries (3 attempts by default).
 * Resolves only with a 2xx Response; otherwise rejects with HttpError or the network error.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: FetchWithRetryOptions = {},
): Promise<Response> {
  const { timeoutMs = 5000, ...retryOptions } = options;

  return withRetry(
    async () => {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new HttpError(response.status, url, body);
      }
      return response;
    },
    {
      ...retryOptions,
      shouldRetry: (error, attempt) => {
        // Non-retryable client errors (400, 404, 422, ...) fail fast.
        if (error instanceof HttpError && !error.retryable) return false;
        return retryOptions.shouldRetry?.(error, attempt) ?? true;
      },
    },
  );
}
