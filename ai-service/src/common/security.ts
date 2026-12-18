import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';

/** Largest JSON body accepted (chat history included). Uploads are multipart and limited separately. */
export const JSON_BODY_LIMIT = '1mb';

/**
 * HTTP hardening for an API that serves only JSON and SSE (OWASP A05 Security Misconfiguration):
 *  - Helmet: nosniff, frame denial, a deny-all CSP (responses are never HTML to render), no
 *    X-Powered-By, strict referrer, cross-origin isolation headers.
 *  - Bounded JSON / urlencoded bodies, so an oversized request cannot tie up memory.
 * The gateway sets the browser-facing headers for the SPA. It hides these upstream copies to
 * avoid duplicates, so this layer matters when the service is reached directly.
 */
export function applySecurityMiddleware(app: NestExpressApplication): void {
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
      },
      // The Angular dev server (localhost:4200) calls this API cross-origin with CORS: same-site, not same-origin.
      crossOriginResourcePolicy: { policy: 'same-site' },
      // TLS terminates in front of the service (gateway / ingress), which owns HSTS.
      strictTransportSecurity: false,
    }),
  );
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: '16kb', extended: false });
  app.use(bodyParserErrorHandler);
}

/**
 * Body-parser failures (413 too large, 400 malformed JSON) happen before Nest's exception filters,
 * where Express's default handler would print a stack trace outside production. Answer with the
 * service's usual { statusCode, message } shape instead.
 */
export function bodyParserErrorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  const e = err as { type?: string; status?: number } | undefined;
  if (!e || typeof e.type !== 'string' || typeof e.status !== 'number') {
    next(err);
    return;
  }
  const statusCode = e.status === 413 ? 413 : 400;
  const message = statusCode === 413 ? `Request body too large (max ${JSON_BODY_LIMIT})` : 'Malformed request body';
  res.status(statusCode).json({ statusCode, message });
}
