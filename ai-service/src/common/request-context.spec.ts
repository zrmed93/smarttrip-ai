import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { RequestAwareLogger } from './request-aware.logger.js';
import { currentRequestId, requestIdMiddleware, runWithRequestId, sanitizeRequestId } from './request-context.js';

/** Runs the middleware with a fake request and reports the id seen downstream and the response header. */
function runMiddleware(header: string | undefined): { seen: string | undefined; responseHeader: string | undefined } {
  const req = { headers: header === undefined ? {} : { 'x-request-id': header } } as unknown as Request;
  let responseHeader: string | undefined;
  const res = { setHeader: (_name: string, value: string) => (responseHeader = value) } as unknown as Response;
  let seen: string | undefined;
  requestIdMiddleware(req, res, (() => (seen = currentRequestId())) as NextFunction);
  return { seen, responseHeader };
}

describe('request id context', () => {
  it('adopts the gateway X-Request-Id and echoes it in the response', () => {
    assert.deepEqual(runMiddleware('abc-123'), { seen: 'abc-123', responseHeader: 'abc-123' });
  });

  it('generates an id when the header is missing or unsafe', () => {
    for (const header of [undefined, '', 'a b', 'x\r\nSet-Cookie: y', 'z'.repeat(129)]) {
      const { seen, responseHeader } = runMiddleware(header);
      assert.match(seen!, /^[0-9a-f-]{36}$/, `header ${JSON.stringify(header)}`);
      assert.equal(responseHeader, seen);
    }
  });

  it('keeps the id across awaits and does not leak it outside the run', async () => {
    const seen = await runWithRequestId('req-1', async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return currentRequestId();
    });
    assert.equal(seen, 'req-1');
    assert.equal(currentRequestId(), undefined);
  });

  it('runWithRequestId without an id runs in the caller context', () => {
    assert.equal(runWithRequestId(undefined, () => currentRequestId()), undefined);
  });

  it('sanitizeRequestId accepts uuids and gateway ids only', () => {
    assert.equal(sanitizeRequestId('0f8fad5b-d9cb-469f-a165-70867728950e'), '0f8fad5b-d9cb-469f-a165-70867728950e');
    assert.equal(sanitizeRequestId('5f2b9c0e1a7d4c3b8e6f'), '5f2b9c0e1a7d4c3b8e6f');
    assert.equal(sanitizeRequestId(42), undefined);
    assert.equal(sanitizeRequestId('id\nforged'), undefined);
  });
});

/** Exposes the protected formatters. */
class TestLogger extends RequestAwareLogger {
  contextOf(name: string): string {
    return this.formatContext(name);
  }

  json(message: string): Record<string, unknown> {
    return this.getJsonLogObject(message, { context: 'Test', logLevel: 'log' });
  }
}

describe('RequestAwareLogger', () => {
  it('text: prefixes the context with the current request id', () => {
    const logger = new TestLogger('text', { colors: false });
    assert.doesNotMatch(logger.contextOf('BriefingService'), /req=/);
    runWithRequestId('req-7', () => assert.match(logger.contextOf('BriefingService'), /^\[req=req-7\] \[BriefingService\]/));
  });

  it('json: adds a requestId field', () => {
    const logger = new TestLogger('json');
    assert.equal(logger.json('hello').requestId, undefined);
    runWithRequestId('req-8', () => {
      const line = logger.json('hello');
      assert.equal(line.requestId, 'req-8');
      assert.equal(line.message, 'hello');
      assert.equal(line.context, 'Test');
    });
  });
});
