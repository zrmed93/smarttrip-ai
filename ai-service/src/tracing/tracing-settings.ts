import { z } from 'zod';

/**
 * Distributed tracing settings, read by the --import bootstrap (src/instrumentation.ts) before Nest
 * starts. Parsing is lenient: an invalid value falls back to its default and is reported in
 * `warnings`, because tracing must never stop the service from starting.
 *
 *   TRACING_ENABLED=false                 no OpenTelemetry at all (no spans, no traceparent, no trace ids in logs)
 *   OTEL_EXPORTER_OTLP_TRACES_ENDPOINT    OTLP/HTTP traces URL, e.g. http://tempo:4318/v1/traces.
 *                                         Unset: spans are created (trace ids in logs, traceparent forwarded)
 *                                         but never exported.
 *   TRACING_EXPORT_ENABLED=false          same as an unset endpoint (e.g. compose without the observability profile)
 *   TRACING_SAMPLE_RATIO=1.0              share of NEW traces that are sampled (parent-based: a sampled
 *                                         traceparent from booking-service is always followed)
 *   OTEL_SERVICE_NAME=ai-service, OTEL_LOG_LEVEL=none (OpenTelemetry's own diagnostics)
 */
export interface TracingSettings {
  enabled: boolean;
  /** OTLP/HTTP traces endpoint, or undefined when spans are not exported. */
  exportEndpoint: string | undefined;
  sampleRatio: number;
  serviceName: string;
  diagLogLevel: 'none' | 'error' | 'warn' | 'info' | 'debug' | 'verbose' | 'all';
  /** Invalid values that were replaced by their defaults (logged once at startup). */
  warnings: string[];
}

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const fields = {
  TRACING_ENABLED: bool.default(true),
  TRACING_EXPORT_ENABLED: bool.default(true),
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  TRACING_SAMPLE_RATIO: z.coerce.number().min(0).max(1).default(1),
  OTEL_SERVICE_NAME: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).default('ai-service'),
  OTEL_LOG_LEVEL: z
    .string()
    .transform((v) => v.toLowerCase())
    .pipe(z.enum(['none', 'error', 'warn', 'info', 'debug', 'verbose', 'all']))
    .default('none'),
};
type Field = keyof typeof fields;

export function readTracingSettings(env: NodeJS.ProcessEnv = process.env): TracingSettings {
  const warnings: string[] = [];
  const read = <K extends Field>(key: K): z.output<(typeof fields)[K]> => {
    const raw = env[key]?.trim();
    const schema = fields[key] as unknown as z.ZodType<z.output<(typeof fields)[K]>>;
    const parsed = schema.safeParse(raw === '' ? undefined : raw);
    if (parsed.success) return parsed.data;
    warnings.push(`${key} is invalid; using its default`);
    return schema.parse(undefined);
  };

  const enabled = read('TRACING_ENABLED');
  const endpoint = read('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT');
  return {
    enabled,
    exportEndpoint: enabled && read('TRACING_EXPORT_ENABLED') ? endpoint : undefined,
    sampleRatio: read('TRACING_SAMPLE_RATIO'),
    serviceName: read('OTEL_SERVICE_NAME'),
    diagLogLevel: read('OTEL_LOG_LEVEL'),
    warnings,
  };
}
