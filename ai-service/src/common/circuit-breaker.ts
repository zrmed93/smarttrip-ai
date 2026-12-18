/**
 * Circuit Breaker pattern (one breaker per downstream dependency), built on opossum.
 *
 *   CLOSED --(error rate > threshold, after volumeThreshold calls in the rolling window)--> OPEN
 *   OPEN   --(resetTimeoutMs elapsed)--> HALF_OPEN: exactly one trial call is let through
 *   HALF_OPEN --trial succeeds--> CLOSED      HALF_OPEN --trial fails--> OPEN (new cooldown)
 *
 * While OPEN, execute() rejects immediately with CircuitOpenError: the wrapped function is not
 * called, so neither its timeout nor its retries are paid. Retries (fetchWithRetry, the AI SDK's
 * maxRetries) therefore run INSIDE the breaker: one logical call = one success/failure sample.
 *
 * Only outage signals count as failures (isDependencyFailure): timeouts, network errors, 429 and
 * 5xx. Other 4xx (unknown wallet, invalid request) and content errors (the model returned an
 * object that fails the schema) mean the dependency is up and answering.
 */
import { Logger } from '@nestjs/common';
import CircuitBreaker from 'opossum';

export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface BreakerSettings {
  /** Minimum calls in the rolling window before the breaker may open. */
  volumeThreshold: number;
  /** Opens when failures / calls in the rolling window exceed this percentage. */
  errorThresholdPercentage: number;
  /** How long the breaker stays OPEN before letting one HALF_OPEN trial call through. */
  resetTimeoutMs: number;
  /** Length of the rolling statistics window. */
  rollingWindowMs: number;
}

export interface BreakerSnapshot {
  state: BreakerState;
  /** Health wording: an open breaker degrades the service, it does not make it DOWN. */
  status: 'up' | 'degraded';
  /** Calls / failures / fast-fail rejections in the current rolling window. */
  window: { calls: number; failures: number; rejected: number };
  /** Remaining cooldown while OPEN, else 0. */
  retryAfterMs: number;
}

/** Thrown instead of calling the dependency while its breaker is OPEN (or a HALF_OPEN trial is running). */
export class CircuitOpenError extends Error {
  override readonly name = 'CircuitOpenError';

  constructor(
    readonly dependency: string,
    readonly retryAfterMs: number,
  ) {
    super(`${dependency} is temporarily unavailable (circuit open, retry in ~${Math.max(1, Math.ceil(retryAfterMs / 1000))}s)`);
  }
}

/**
 * true  -> the dependency looks unhealthy: count it against the breaker.
 * false -> the dependency answered (4xx other than 429, validation/content errors): do not count it.
 */
export function isDependencyFailure(error: unknown): boolean {
  const chain = causeChain(error);
  for (const e of chain) {
    const status = httpStatus(e);
    if (status !== undefined) return status === 429 || status >= 500;
  }
  if (chain.some(isTimeout)) return true;
  if (chain.some(isNetworkError)) return true;
  // A deliberate, non-timeout abort (e.g. the caller went away) says nothing about the dependency.
  if (chain.some((e) => e instanceof Error && e.name === 'AbortError')) return false;
  // AI SDK errors other than API/retry errors are client-side or content problems
  // (NoObjectGeneratedError, TypeValidationError, InvalidPromptError, ...): the model answered.
  const top = chain[0];
  if (top instanceof Error && top.name.startsWith('AI_')) return top.name === 'AI_APICallError' || top.name === 'AI_RetryError';
  // Unknown failure shape: be conservative and count it.
  return true;
}

export function isTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  return error.name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT';
}

function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  return (
    (error instanceof TypeError && error.message === 'fetch failed') ||
    (typeof code === 'string' && /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_)/.test(code))
  );
}

/** HttpError.status (fetchWithRetry), APICallError.statusCode (AI SDK). */
function httpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
  const value = typeof statusCode === 'number' ? statusCode : typeof status === 'number' ? status : undefined;
  return value !== undefined && value >= 400 && value <= 599 ? value : undefined;
}

/** error, RetryError.lastError, error.cause, ... (bounded, cycle-safe). */
function causeChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  while (current !== undefined && current !== null && chain.length < 5 && !chain.includes(current)) {
    chain.push(current);
    const next = current as { lastError?: unknown; cause?: unknown };
    current = next.lastError ?? next.cause;
  }
  return chain;
}

type Thunk = () => Promise<unknown>;

export class DependencyBreaker {
  private readonly breaker: CircuitBreaker<[Thunk], unknown>;
  private readonly logger: Logger;
  private openedAt = 0;

  constructor(
    readonly name: string,
    readonly settings: BreakerSettings,
    isFailure: (error: unknown) => boolean = isDependencyFailure,
    /** Called on every transition (metrics: circuit_breaker_transitions_total). */
    private readonly onStateChange: (state: BreakerState) => void = () => undefined,
  ) {
    this.logger = new Logger(`CircuitBreaker:${name}`);
    // The action is a thunk, so one breaker guards every operation of the dependency.
    this.breaker = new CircuitBreaker((fn: Thunk) => fn(), {
      // Each call carries its own timeouts (per attempt, retries included); opossum's would cut retries short.
      timeout: false,
      volumeThreshold: settings.volumeThreshold,
      errorThresholdPercentage: settings.errorThresholdPercentage,
      resetTimeout: settings.resetTimeoutMs,
      rollingCountTimeout: settings.rollingWindowMs,
      rollingCountBuckets: 10,
      rollingPercentilesEnabled: false,
      enableSnapshots: false,
      // errorFilter returning true means "not a failure".
      errorFilter: (error: unknown) => !isFailure(error),
    });

    this.breaker.on('open', () => {
      this.openedAt = Date.now();
      const { calls, failures } = this.window();
      this.logger.warn(
        `state -> OPEN (${failures}/${calls} calls failed in the last ${settings.rollingWindowMs}ms); ` +
          `failing fast for ${settings.resetTimeoutMs}ms`,
      );
      this.onStateChange('OPEN');
    });
    this.breaker.on('halfOpen', () => {
      this.logger.log('state -> HALF_OPEN (next call is a trial)');
      this.onStateChange('HALF_OPEN');
    });
    this.breaker.on('close', () => {
      this.logger.log('state -> CLOSED (dependency recovered)');
      this.onStateChange('CLOSED');
    });
  }

  /**
   * Runs fn through the breaker. While OPEN rejects with CircuitOpenError without calling fn.
   * fn is invoked synchronously when the call is admitted (callers rely on it to start a stream).
   */
  async execute<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return (await this.breaker.fire(fn)) as T;
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'EOPENBREAKER') {
        throw new CircuitOpenError(this.name, this.retryAfterMs());
      }
      throw error;
    }
  }

  get state(): BreakerState {
    if (this.breaker.closed) return 'CLOSED';
    return this.breaker.halfOpen ? 'HALF_OPEN' : 'OPEN';
  }

  snapshot(): BreakerSnapshot {
    const state = this.state;
    return {
      state,
      status: state === 'CLOSED' ? 'up' : 'degraded',
      window: this.window(),
      retryAfterMs: this.retryAfterMs(),
    };
  }

  /** Stops the rolling-window interval (module shutdown, tests). */
  shutdown(): void {
    this.breaker.shutdown();
  }

  private retryAfterMs(): number {
    if (this.state !== 'OPEN') return 0;
    return Math.max(0, this.openedAt + this.settings.resetTimeoutMs - Date.now());
  }

  private window() {
    const { fires, failures, rejects } = this.breaker.stats;
    // opossum counts fast-fail rejections as fires too; report real calls separately.
    return { calls: fires - rejects, failures, rejected: rejects };
  }
}
