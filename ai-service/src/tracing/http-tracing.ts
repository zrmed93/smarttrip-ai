import { context, trace } from '@opentelemetry/api';
import { RPCType, getRPCMetadata } from '@opentelemetry/core';
import type { NextFunction, Request, Response } from 'express';
import { currentRequestId } from '../common/request-context.js';
import { routeTemplate } from '../metrics/metrics.service.js';
import { ATTR } from './spans.js';

/**
 * Enriches the SERVER span that the http instrumentation opened for this request (runs after
 * requestIdMiddleware):
 *  - smarttrip.request_id = X-Request-Id, so a trace can be found from a log line or a support ticket
 *    (Tempo: { span.smarttrip.request_id = "..." })
 *  - http.route = the matched route template, which also renames the span "POST /api/ai/chat".
 *    The template is known only after routing, so it is handed over when the response finishes,
 *    before the instrumentation ends the span on "close".
 * No-op when tracing is off or the path is untraced (/metrics, /api/ai/health).
 */
export function httpTracingMiddleware(req: Request, res: Response, next: NextFunction): void {
  const span = trace.getActiveSpan();
  if (span) {
    const requestId = currentRequestId();
    if (requestId) span.setAttribute(ATTR.requestId, requestId);
    const rpc = getRPCMetadata(context.active());
    if (rpc?.type === RPCType.HTTP) {
      res.once('finish', () => {
        const route = routeTemplate(req);
        if (route !== 'UNMATCHED') rpc.route = route;
      });
    }
  }
  next();
}
