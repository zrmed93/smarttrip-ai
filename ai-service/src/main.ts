import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { UpstreamErrorFilter } from './common/upstream-error.filter.js';
import { APP_CONFIG, type AppConfig } from './config/app-config.js';

// Local development: load ai-service/.env when present (Docker passes real env vars instead).
try {
  process.loadEnvFile();
} catch {
  /* no .env file */
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: false });
  const config = app.get<AppConfig>(APP_CONFIG);

  // Every route lives under /api/ai so the Nginx gateway can proxy /api/ai/* untouched.
  app.setGlobalPrefix('api/ai');
  app.useGlobalFilters(new UpstreamErrorFilter());
  app.enableCors({ origin: config.corsOrigins, exposedHeaders: ['X-LLM-Provider'] });
  app.enableShutdownHooks();

  await app.listen(config.port, '0.0.0.0');
  Logger.log(`ai-service listening on http://localhost:${config.port}/api/ai`, 'Bootstrap');
}

void bootstrap();
