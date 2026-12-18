import { ConsoleLogger, type ConsoleLoggerOptions, type LogLevel } from '@nestjs/common';
import { currentRequestId } from './request-context.js';

/**
 * Nest's ConsoleLogger plus the current X-Request-Id on every line, so one id can be grepped across
 * the gateway, booking-service and ai-service logs.
 *
 *   text (LOG_FORMAT=text, default):  ... LOG [req=7f3c…] [BriefingService] message
 *   json (LOG_FORMAT=json):           {"level":"log",...,"context":"BriefingService","requestId":"7f3c…"}
 *
 * Lines written outside a request or message (startup, timers) have no id.
 */
export class RequestAwareLogger extends ConsoleLogger {
  constructor(format: 'text' | 'json' = 'text', options: ConsoleLoggerOptions = {}) {
    super({ ...options, json: format === 'json' });
  }

  protected override formatContext(context: string): string {
    const requestId = currentRequestId();
    const base = super.formatContext(context);
    return requestId ? `[req=${requestId}] ${base}` : base;
  }

  protected override getJsonLogObject(
    message: unknown,
    options: { context: string; logLevel: LogLevel; writeStreamType?: 'stdout' | 'stderr'; errorStack?: unknown; params?: Record<string, unknown>; error?: Error },
  ) {
    const logObject = super.getJsonLogObject(message, options);
    const requestId = currentRequestId();
    if (requestId) logObject['requestId'] = requestId;
    return logObject;
  }
}
