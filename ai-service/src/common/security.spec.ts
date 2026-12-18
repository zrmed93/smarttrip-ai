import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { bodyParserErrorHandler } from './security.js';

function fakeResponse() {
  const sent: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      sent.status = code;
      return this;
    },
    json(body: unknown) {
      sent.body = body;
      return this;
    },
  } as unknown as Response;
  return { res, sent };
}

describe('bodyParserErrorHandler', () => {
  it('answers 413 for oversized bodies without a stack trace', () => {
    const { res, sent } = fakeResponse();
    bodyParserErrorHandler({ type: 'entity.too.large', status: 413, stack: 'secret' }, {} as Request, res, () => undefined);
    assert.equal(sent.status, 413);
    assert.deepEqual(Object.keys(sent.body as object), ['statusCode', 'message']);
  });

  it('answers 400 for malformed JSON', () => {
    const { res, sent } = fakeResponse();
    bodyParserErrorHandler({ type: 'entity.parse.failed', status: 400 }, {} as Request, res, () => undefined);
    assert.deepEqual(sent.body, { statusCode: 400, message: 'Malformed request body' });
  });

  it('passes other errors on', () => {
    let forwarded: unknown;
    const next = ((err: unknown) => (forwarded = err)) as NextFunction;
    const error = new Error('boom');
    bodyParserErrorHandler(error, {} as Request, fakeResponse().res, next);
    assert.equal(forwarded, error);
  });
});
