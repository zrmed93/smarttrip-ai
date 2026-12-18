import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { RequestAwareLogger } from './common/request-aware.logger.js';
import { REQUEST_ID_HEADER, requestIdMiddleware } from './common/request-context.js';
import { applySecurityMiddleware } from './common/security.js';
import { UpstreamErrorFilter } from './common/upstream-error.filter.js';
import { APP_CONFIG, loadConfig, type AppConfig } from './config/app-config.js';
import { METRICS_PATH, MetricsService } from './metrics/metrics.service.js';
import { httpTracingMiddleware } from './tracing/http-tracing.js';

// Local development: load ai-service/.env when present (Docker passes real env vars instead).
try {
  process.loadEnvFile();
} catch {
  /* no .env file */
}

async function bootstrap(): Promise<void> {
  // Every log line carries the current X-Request-Id; LOG_FORMAT=json for one JSON object per line.
  const logger = new RequestAwareLogger(loadConfig().logFormat);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger });
  const config = app.get<AppConfig>(APP_CONFIG);

  // Observability first, so the request id and the timing cover everything below (security, routes, errors).
  // The OpenTelemetry SERVER span already exists here: it is opened by the http instrumentation that
  // src/instrumentation.ts loads with --import (see package.json "start").
  app.use(requestIdMiddleware);
  app.use(httpTracingMiddleware);
  app.use(app.get(MetricsService).httpMiddleware());

  // Helmet headers + bounded JSON bodies (OWASP A05). Applies even when ai-service is called
  // directly instead of through the gateway.
  applySecurityMiddleware(app);
  // Every route lives under /api/ai so the Nginx gateway can proxy /api/ai/* untouched.
  // /metrics stays outside it: Prometheus scrapes it internally, the gateway never routes it.
  app.setGlobalPrefix('api/ai', { exclude: [METRICS_PATH.slice(1)] });
  app.useGlobalFilters(new UpstreamErrorFilter());
  app.enableCors({ origin: config.corsOrigins, exposedHeaders: ['X-LLM-Provider', REQUEST_ID_HEADER] });
  app.enableShutdownHooks();

  await app.listen(config.port, '0.0.0.0');
  Logger.log(`ai-service listening on http://localhost:${config.port}/api/ai`, 'Bootstrap');
}

void bootstrap();
