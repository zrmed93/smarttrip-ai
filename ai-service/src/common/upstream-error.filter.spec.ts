import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CircuitOpenError } from './circuit-breaker.js';
import { HttpError } from './retry.js';
import { UpstreamErrorFilter } from './upstream-error.filter.js';

function fakeHost() {
  const res = {
    headersSent: false,
    statusCode: 0,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    end() {},
  };
  const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
  return { res, host };
}

describe('UpstreamErrorFilter', () => {
  it('maps an open circuit to 503 { statusCode, message } with Retry-After', () => {
    const { res, host } = fakeHost();
    new UpstreamErrorFilter().catch(new CircuitOpenError('gemini', 12_300), host);
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.body, { statusCode: 503, message: 'gemini is temporarily unavailable (circuit open, retry in ~13s)' });
    assert.equal(res.headers['Retry-After'], '13');
  });

  it('still maps booking-service 5xx to 502 and 4xx to its status', () => {
    const a = fakeHost();
    new UpstreamErrorFilter().catch(new HttpError(500, 'u', ''), a.host);
    assert.equal(a.res.statusCode, 502);
    const b = fakeHost();
    new UpstreamErrorFilter().catch(new HttpError(404, 'u', '{"detail":"No wallet"}'), b.host);
    assert.deepEqual(b.res.body, { statusCode: 404, message: 'No wallet' });
  });
});
