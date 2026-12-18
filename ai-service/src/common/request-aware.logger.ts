import { ConsoleLogger, type ConsoleLoggerOptions, type LogLevel } from '@nestjs/common';
import { currentTraceId } from '../tracing/spans.js';
import { currentRequestId } from './request-context.js';

/**
 * Nest's ConsoleLogger plus the current X-Request-Id and OpenTelemetry trace id on every line, so
 * one id can be grepped across the gateway, booking-service and ai-service logs, and the trace
 * opened in Grafana Tempo.
 *
 *   text (LOG_FORMAT=text, default):  ... LOG [req=7f3c… trace=4bf92f35…] [BriefingService] message
 *   json (LOG_FORMAT=json):           {"level":"log",...,"context":"BriefingService","requestId":"7f3c…","traceId":"4bf92f35…"}
 *
 * Lines written outside a request or message (startup, timers) have neither id.
 */
export class RequestAwareLogger extends ConsoleLogger {
  constructor(format: 'text' | 'json' = 'text', options: ConsoleLoggerOptions = {}) {
    super({ ...options, json: format === 'json' });
  }

  protected override formatContext(context: string): string {
    const ids = [currentRequestId() && `req=${currentRequestId()}`, currentTraceId() && `trace=${currentTraceId()}`].filter(Boolean);
    const base = super.formatContext(context);
    return ids.length ? `[${ids.join(' ')}] ${base}` : base;
  }

  protected override getJsonLogObject(
    message: unknown,
    options: { context: string; logLevel: LogLevel; writeStreamType?: 'stdout' | 'stderr'; errorStack?: unknown; params?: Record<string, unknown>; error?: Error },
  ) {
    const logObject = super.getJsonLogObject(message, options);
    const requestId = currentRequestId();
    if (requestId) logObject['requestId'] = requestId;
    const traceId = currentTraceId();
    if (traceId) logObject['traceId'] = traceId;
    return logObject;
  }
}
