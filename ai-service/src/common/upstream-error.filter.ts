import { ArgumentsHost, Catch, HttpStatus, Logger, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { CircuitOpenError } from './circuit-breaker.js';
import { HttpError } from './retry.js';

/**
 * Maps booking-service failures (after fetchWithRetry gave up) to meaningful HTTP codes:
 * upstream 4xx (e.g. unknown wallet) keeps its status, 5xx / network errors become 502.
 * An OPEN circuit breaker (booking-service or Gemini) becomes 503 with Retry-After: the request
 * failed fast without touching the dependency.
 */
@Catch(HttpError, TypeError, CircuitOpenError)
export class UpstreamErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('UpstreamError');

  catch(error: HttpError | TypeError | CircuitOpenError, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (error instanceof CircuitOpenError) {
      this.logger.warn(error.message);
      if (!res.headersSent) res.setHeader('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))));
      this.send(res, HttpStatus.SERVICE_UNAVAILABLE, error.message);
      return;
    }
    // fetch() rejects with TypeError on network failure; any other TypeError is a programming bug.
    const isFetchFailure = error instanceof TypeError && error.message === 'fetch failed';
    if (error instanceof TypeError && !isFetchFailure) {
      this.logger.error(error.stack ?? error.message);
      this.send(res, HttpStatus.INTERNAL_SERVER_ERROR, 'Internal server error');
      return;
    }

    const status = error instanceof HttpError && error.status < 500 ? error.status : HttpStatus.BAD_GATEWAY;
    this.logger.warn(`booking-service call failed: ${error.message}`);
    this.send(res, status, status === HttpStatus.BAD_GATEWAY ? 'booking-service is unavailable' : upstreamDetail(error));
  }

  private send(res: Response, status: number, message: string): void {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(status).json({ statusCode: status, message });
  }
}

/** booking-service answers RFC 7807 problem details: surface their "detail" field. */
function upstreamDetail(error: HttpError | TypeError | CircuitOpenError): string {
  if (!(error instanceof HttpError)) return error.message;
  try {
    const problem = JSON.parse(error.body) as { detail?: string; title?: string };
    return problem.detail ?? problem.title ?? `booking-service returned ${error.status}`;
  } catch {
    return `booking-service returned ${error.status}`;
  }
}
