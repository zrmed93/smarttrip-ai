import type { HttpInterceptorFn } from '@angular/common/http';

/**
 * Correlation id for one API call. The gateway forwards it (or generates one) so a user action
 * can be traced through booking-service, RabbitMQ and ai-service logs.
 * crypto.randomUUID only exists in secure contexts (https or localhost), hence the fallback.
 */
export function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 14)}`;
}

/** Adds X-Request-Id to every /api call made through HttpClient. */
export const requestIdInterceptor: HttpInterceptorFn = (req, next) =>
  req.url.startsWith('/api/') && !req.headers.has('X-Request-Id')
    ? next(req.clone({ setHeaders: { 'X-Request-Id': newRequestId() } }))
    : next(req);
