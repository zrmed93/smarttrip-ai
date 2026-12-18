import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { APICallError, RetryError } from 'ai';
import { CircuitOpenError, DependencyBreaker, isDependencyFailure, type BreakerSettings } from './circuit-breaker.js';
import { HttpError, sleep, withRetry } from './retry.js';

const settings: BreakerSettings = {
  volumeThreshold: 3,
  errorThresholdPercentage: 50,
  resetTimeoutMs: 60,
  rollingWindowMs: 10_000,
};

const apiError = (statusCode: number) =>
  new APICallError({ message: `HTTP ${statusCode}`, url: 'https://gemini', requestBodyValues: {}, statusCode });

describe('isDependencyFailure', () => {
  it('counts 5xx, 429, timeouts and network errors', () => {
    assert.equal(isDependencyFailure(new HttpError(503, 'u', '')), true);
    assert.equal(isDependencyFailure(new HttpError(500, 'u', '')), true);
    assert.equal(isDependencyFailure(new HttpError(429, 'u', '')), true);
    assert.equal(isDependencyFailure(new TypeError('fetch failed')), true);
    assert.equal(isDependencyFailure(new DOMException('timeout', 'TimeoutError')), true);
    assert.equal(isDependencyFailure(apiError(503)), true);
    assert.equal(
      isDependencyFailure(new RetryError({ message: 'gave up', reason: 'maxRetriesExceeded', errors: [apiError(429)] })),
      true,
    );
  });

  it('does not count other 4xx, content errors or plain aborts', () => {
    assert.equal(isDependencyFailure(new HttpError(404, 'u', '')), false);
    assert.equal(isDependencyFailure(new HttpError(400, 'u', '')), false);
    assert.equal(isDependencyFailure(apiError(400)), false);
    const noObject = Object.assign(new Error('bad json'), { name: 'AI_NoObjectGeneratedError' });
    assert.equal(isDependencyFailure(noObject), false);
    assert.equal(isDependencyFailure(new DOMException('cancelled', 'AbortError')), false);
  });
});

describe('DependencyBreaker', () => {
  const created: DependencyBreaker[] = [];
  const breaker = (s: BreakerSettings = settings) => {
    const b = new DependencyBreaker('test-dep', s);
    created.push(b);
    return b;
  };
  afterEach(() => created.splice(0).forEach((b) => b.shutdown()));

  const fail = (b: DependencyBreaker, error: unknown = new HttpError(503, 'u', '')) =>
    b.execute(() => Promise.reject(error)).catch(() => undefined);

  it('stays CLOSED below the volume threshold and opens when it is reached', async () => {
    const b = breaker();
    await fail(b);
    await fail(b);
    assert.equal(b.state, 'CLOSED');
    await fail(b);
    assert.equal(b.state, 'OPEN');
    assert.equal(b.snapshot().status, 'degraded');
  });

  it('non-failure errors (404) propagate but never open the breaker', async () => {
    const b = breaker();
    for (let i = 0; i < 5; i++) {
      await assert.rejects(b.execute(() => Promise.reject(new HttpError(404, 'u', ''))), HttpError);
    }
    assert.equal(b.state, 'CLOSED');
  });

  it('OPEN rejects with CircuitOpenError without calling the function or its retries', async () => {
    const b = breaker();
    for (let i = 0; i < 3; i++) await fail(b);

    let attempts = 0;
    const error = await b
      .execute(() =>
        withRetry(
          async () => {
            attempts++;
            return 'never';
          },
          { maxAttempts: 3, baseDelayMs: 1 },
        ),
      )
      .catch((e: unknown) => e);

    assert.ok(error instanceof CircuitOpenError);
    assert.equal(error.dependency, 'test-dep');
    assert.ok(error.retryAfterMs > 0 && error.retryAfterMs <= settings.resetTimeoutMs);
    assert.equal(attempts, 0);
  });

  it('retries run inside the breaker: one failed retry sequence is one failure sample', async () => {
    const b = breaker();
    let attempts = 0;
    const failingWithRetries = () =>
      b
        .execute(() =>
          withRetry(
            async () => {
              attempts++;
              throw new HttpError(503, 'u', '');
            },
            { maxAttempts: 3, baseDelayMs: 1 },
          ),
        )
        .catch(() => undefined);

    await failingWithRetries();
    await failingWithRetries();
    assert.equal(attempts, 6);
    assert.equal(b.state, 'CLOSED'); // 2 samples < volumeThreshold 3
    assert.deepEqual(b.snapshot().window, { calls: 2, failures: 2, rejected: 0 });
  });

  it('goes HALF_OPEN after the cooldown, and a successful trial closes it', async () => {
    const b = breaker();
    for (let i = 0; i < 3; i++) await fail(b);
    await sleep(settings.resetTimeoutMs + 30);
    assert.equal(b.state, 'HALF_OPEN');

    assert.equal(await b.execute(async () => 'ok'), 'ok');
    assert.equal(b.state, 'CLOSED');
    assert.equal(b.snapshot().status, 'up');
  });

  it('a failed HALF_OPEN trial re-opens it; concurrent calls during the trial fail fast', async () => {
    const b = breaker();
    for (let i = 0; i < 3; i++) await fail(b);
    await sleep(settings.resetTimeoutMs + 30);

    let rejectTrial!: (e: unknown) => void;
    const trial = b.execute(() => new Promise((_, reject) => (rejectTrial = reject)));
    let concurrentCalled = false;
    await assert.rejects(
      b.execute(async () => {
        concurrentCalled = true;
      }),
      CircuitOpenError,
    );
    assert.equal(concurrentCalled, false);

    rejectTrial(new TypeError('fetch failed'));
    await assert.rejects(trial, TypeError);
    assert.equal(b.state, 'OPEN');
  });
});
