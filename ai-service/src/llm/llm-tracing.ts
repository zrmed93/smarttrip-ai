import { SpanKind, context, trace, type Span } from '@opentelemetry/api';
import type { LlmOperation, LlmOutcome, LlmTokenUsage } from '../metrics/metrics.service.js';
import { markError, tracer } from '../tracing/spans.js';

/** OpenTelemetry GenAI semantic conventions: gen_ai.operation.name per SmartTrip LLM operation. */
const GEN_AI_OPERATION: Record<LlmOperation, string> = {
  chat: 'chat',
  structured: 'generate_content',
  text: 'generate_content',
  embed: 'embeddings',
};

/**
 * CLIENT span for one LLM call, e.g. "chat gemini-3.5-flash". Attributes: operation, provider,
 * model, outcome and token counts. Deliberately NO gen_ai.input.messages / gen_ai.output.messages /
 * system instructions / tool arguments: prompts and model output never leave the service in a span.
 */
export function startLlmSpan(operation: LlmOperation, model: string): Span {
  return tracer().startSpan(`${GEN_AI_OPERATION[operation]} ${model}`, {
    kind: SpanKind.CLIENT,
    attributes: {
      'gen_ai.operation.name': GEN_AI_OPERATION[operation],
      'gen_ai.provider.name': 'gcp.gemini',
      'gen_ai.request.model': model,
      'smarttrip.llm.operation': operation,
    },
  });
}

/** Ends the span with the same outcome as smarttrip_llm_requests_total; anything but success is an ERROR. */
export function endLlmSpan(span: Span, outcome: LlmOutcome, usage?: LlmTokenUsage, error?: unknown): void {
  span.setAttribute('smarttrip.llm.outcome', outcome);
  if (usage?.inputTokens != null) span.setAttribute('gen_ai.usage.input_tokens', usage.inputTokens);
  if (usage?.outputTokens != null) span.setAttribute('gen_ai.usage.output_tokens', usage.outputTokens);
  if (outcome === 'circuit_open') markError(span, error, 'CircuitOpenError');
  else if (outcome !== 'success') markError(span, error);
  span.end();
}

/** Runs fn with the span active, so work it triggers (chat tool calls to booking-service) nests under it. */
export function inSpan<T>(span: Span, fn: () => T): T {
  return context.with(trace.setSpan(context.active(), span), fn);
}
