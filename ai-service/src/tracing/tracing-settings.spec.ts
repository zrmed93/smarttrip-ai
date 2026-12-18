import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NoopSpanProcessor } from '@opentelemetry/sdk-trace';
import { isUntracedRequest, spanProcessorsFor } from './tracing-sdk.js';
import { readTracingSettings } from './tracing-settings.js';

describe('tracing settings', () => {
  it('defaults: tracing on, nothing exported (the service runs without Tempo), every new trace sampled', () => {
    const s = readTracingSettings({});
    assert.equal(s.enabled, true);
    assert.equal(s.exportEndpoint, undefined);
    assert.equal(s.sampleRatio, 1);
    assert.equal(s.serviceName, 'ai-service');
    assert.equal(s.diagLogLevel, 'none');
    assert.deepEqual(s.warnings, []);
  });

  it('exports to the OTLP endpoint unless TRACING_EXPORT_ENABLED=false or TRACING_ENABLED=false', () => {
    const endpoint = 'http://tempo:4318/v1/traces';
    assert.equal(readTracingSettings({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: endpoint }).exportEndpoint, endpoint);
    assert.equal(readTracingSettings({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: endpoint, TRACING_EXPORT_ENABLED: 'false' }).exportEndpoint, undefined);
    const off = readTracingSettings({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: endpoint, TRACING_ENABLED: 'false' });
    assert.equal(off.enabled, false);
    assert.equal(off.exportEndpoint, undefined);
  });

  it('an empty endpoint means "not exporting"', () => {
    assert.equal(readTracingSettings({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: '  ' }).exportEndpoint, undefined);
  });

  it('invalid values fall back to their defaults with a warning instead of failing startup', () => {
    const s = readTracingSettings({
      TRACING_ENABLED: 'yes',
      TRACING_SAMPLE_RATIO: '1.5',
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'ftp://tempo',
      OTEL_SERVICE_NAME: 'ai service\n',
    });
    assert.equal(s.enabled, true);
    assert.equal(s.sampleRatio, 1);
    assert.equal(s.exportEndpoint, undefined);
    assert.equal(s.serviceName, 'ai-service');
    assert.equal(s.warnings.length, 4);
  });

  it('accepts a sample ratio between 0 and 1', () => {
    assert.equal(readTracingSettings({ TRACING_SAMPLE_RATIO: '0.25' }).sampleRatio, 0.25);
  });

  it('without an endpoint the provider still runs (trace ids, propagation) but exports nothing', () => {
    const processors = spanProcessorsFor(readTracingSettings({}));
    assert.equal(processors.length, 1);
    assert.ok(processors[0] instanceof NoopSpanProcessor);
  });

  it('health checks and Prometheus scrapes are not traced', () => {
    assert.equal(isUntracedRequest('/metrics'), true);
    assert.equal(isUntracedRequest('/api/ai/health?probe=1'), true);
    assert.equal(isUntracedRequest('/api/ai/chat'), false);
  });
});
