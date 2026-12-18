/**
 * Correlation id (X-Request-Id) for the current unit of work, carried across async calls with
 * AsyncLocalStorage so every log line, outbound call and published event can include it without
 * passing it through each function by hand.
 *
 *   HTTP:  requestIdMiddleware  -> runs the rest of the request inside the context
 *   AMQP:  consumers call runWithRequestId(x-request-id header, () => process(...))
 *   Read:  currentRequestId()   (RequestAwareLogger, BookingClientService, publishers)
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const REQUEST_ID_HEADER = 'X-Request-Id';
/** AMQP header name (lowercase, as booking-service writes it). */
export const AMQP_REQUEST_ID_HEADER = 'x-request-id';

interface RequestContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Id of the request or message being handled, or undefined outside one (startup, timers). */
export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

/** Runs fn with the given request id in context (none: fn runs in the caller's context unchanged). */
export function runWithRequestId<T>(requestId: string | undefined, fn: () => T): T {
  return requestId ? storage.run({ requestId }, fn) : fn();
}

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * The id if it is safe to log and forward, else undefined. Values come from clients (the gateway
 * passes the browser's header on), so anything that could forge log lines or headers is dropped.
 */
export function sanitizeRequestId(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_ID.test(value) ? value : undefined;
}

/**
 * Express middleware: adopts the gateway's X-Request-Id (or generates one when the service is called
 * directly), echoes it in the response and runs the rest of the request inside its context.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = sanitizeRequestId(req.headers['x-request-id']) ?? randomUUID();
  res.setHeader(REQUEST_ID_HEADER, requestId);
  storage.run({ requestId }, next);
}
