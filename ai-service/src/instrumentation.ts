/**
 * OpenTelemetry bootstrap. Node loads it BEFORE the application:
 *
 *   node --import ./dist/instrumentation.js dist/main.js
 *
 * The service compiles to ESM, so modules are patched through an ESM loader hook
 * (import-in-the-middle) registered here, ahead of the first `import 'pg'` in the app. This file
 * must not import application code: anything it imports is loaded before the hook exists.
 *
 * Settings: src/tracing/tracing-settings.ts. Tracing never prevents startup: a failure here is
 * logged and the service runs without it.
 */
import { register } from 'node:module';
import { createAddHookMessageChannel } from 'import-in-the-middle';
import { TRACING_SHUTDOWN_KEY } from './tracing/spans.js';
import { readTracingSettings } from './tracing/tracing-settings.js';

// Local development: the same ai-service/.env that main.ts loads (Docker passes real env vars).
try {
  process.loadEnvFile();
} catch {
  /* no .env file */
}

const settings = readTracingSettings();
// Runs before Nest's logger exists: same two formats (LOG_FORMAT=json keeps one JSON object per line).
const log = (message: string) =>
  console.log(
    process.env.LOG_FORMAT?.trim() === 'json'
      ? JSON.stringify({ level: 'log', pid: process.pid, timestamp: Date.now(), message, context: 'Tracing' })
      : `[Tracing] ${message}`,
  );

if (settings.enabled) {
  try {
    const { registerOptions, waitForAllMessagesAcknowledged } = createAddHookMessageChannel();
    register('import-in-the-middle/hook.mjs', import.meta.url, registerOptions);

    const { startTracing } = await import('./tracing/tracing-sdk.js');
    const sdk = startTracing(settings);
    await waitForAllMessagesAcknowledged();

    // Called by TracingLifecycle (Nest onApplicationShutdown): flush buffered spans, bounded in time.
    (globalThis as Record<symbol, unknown>)[TRACING_SHUTDOWN_KEY] = () =>
      Promise.race([sdk.shutdown(), new Promise<void>((resolve) => setTimeout(resolve, 3000).unref())]).catch(() => undefined);

    for (const warning of settings.warnings) log(warning);
    log(
      `OpenTelemetry on (service ${settings.serviceName}, sample ratio ${settings.sampleRatio}); ` +
        (settings.exportEndpoint ? `exporting spans to ${settings.exportEndpoint}` : 'span export off'),
    );
  } catch (error) {
    log(`OpenTelemetry failed to start, continuing without tracing: ${error instanceof Error ? error.message : error}`);
  }
} else {
  log('OpenTelemetry off (TRACING_ENABLED=false)');
}
