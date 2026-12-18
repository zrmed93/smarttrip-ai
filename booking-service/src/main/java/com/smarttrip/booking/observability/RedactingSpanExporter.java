package com.smarttrip.booking.observability;

import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.sdk.common.CompletableResultCode;
import io.opentelemetry.sdk.trace.data.DelegatingSpanData;
import io.opentelemetry.sdk.trace.data.EventData;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.data.StatusData;
import io.opentelemetry.sdk.trace.export.SpanExporter;

import java.util.Collection;
import java.util.List;
import java.util.Set;

/**
 * Export chokepoint of the span data policy: every span is rewritten here before it leaves the JVM,
 * whoever created it (Spring MVC and RabbitMQ observations, the outbox relay).
 * <ul>
 *   <li>status description dropped: Micrometer copies the exception message into it, and a JSON parse
 *       error message can quote the request body. The ERROR code stays.</li>
 *   <li>exception events keep only {@code exception.type} (no message, no stack trace)</li>
 *   <li>{@code url.query} / {@code http.target} dropped, {@code url.full} / {@code http.url} cut at "?"</li>
 *   <li>attributes named for GenAI content or message bodies dropped; string values capped at 512 chars</li>
 * </ul>
 * Applied to every {@link SpanExporter} bean by {@link TracingConfig}. ai-service applies the same
 * rules in src/tracing/redaction.ts.
 */
public final class RedactingSpanExporter implements SpanExporter {

    static final int MAX_VALUE_LENGTH = 512;
    private static final AttributeKey<String> EXCEPTION_TYPE = AttributeKey.stringKey("exception.type");
    private static final Set<String> DROPPED_KEYS = Set.of("url.query", "http.target", "messaging.message.body");
    private static final List<String> DROPPED_PREFIXES = List.of("gen_ai.prompt", "gen_ai.completion", "gen_ai.input.",
            "gen_ai.output.", "gen_ai.system_instructions", "gen_ai.tool.call.arguments", "gen_ai.tool.call.result",
            "http.request.body", "http.response.body");
    private static final Set<String> URL_KEYS = Set.of("url.full", "http.url");

    private final SpanExporter delegate;

    public RedactingSpanExporter(SpanExporter delegate) {
        this.delegate = delegate;
    }

    public SpanExporter delegate() {
        return delegate;
    }

    @Override
    public CompletableResultCode export(Collection<SpanData> spans) {
        return delegate.export(spans.stream().map(RedactingSpanExporter::redact).toList());
    }

    @Override
    public CompletableResultCode flush() {
        return delegate.flush();
    }

    @Override
    public CompletableResultCode shutdown() {
        return delegate.shutdown();
    }

    @Override
    public String toString() {
        return "RedactingSpanExporter{" + delegate + "}";
    }

    public static SpanData redact(SpanData span) {
        return new Redacted(span);
    }

    static Attributes redactAttributes(Attributes attributes) {
        AttributesBuilder out = Attributes.builder();
        attributes.forEach((key, value) -> {
            String name = key.getKey();
            if (DROPPED_KEYS.contains(name) || DROPPED_PREFIXES.stream().anyMatch(name::startsWith)) {
                return;
            }
            if (value instanceof String s) {
                String v = URL_KEYS.contains(name) ? s.split("\\?", 2)[0] : s;
                out.put(AttributeKey.stringKey(name), v.length() > MAX_VALUE_LENGTH ? v.substring(0, MAX_VALUE_LENGTH) : v);
            } else {
                putTyped(out, key, value);
            }
        });
        return out.build();
    }

    @SuppressWarnings("unchecked")
    private static void putTyped(AttributesBuilder out, AttributeKey<?> key, Object value) {
        out.put((AttributeKey<Object>) key, value);
    }

    private static final class Redacted extends DelegatingSpanData {

        private final Attributes attributes;
        private final List<EventData> events;
        private final int droppedAttributes;

        Redacted(SpanData span) {
            super(span);
            this.attributes = redactAttributes(span.getAttributes());
            this.droppedAttributes = span.getTotalAttributeCount() - span.getAttributes().size();
            this.events = span.getEvents().stream().map(Redacted::redactEvent).toList();
        }

        private static EventData redactEvent(EventData event) {
            if ("exception".equals(event.getName())) {
                String type = event.getAttributes().get(EXCEPTION_TYPE);
                return EventData.create(event.getEpochNanos(), "exception",
                        type == null ? Attributes.empty() : Attributes.of(EXCEPTION_TYPE, type));
            }
            return EventData.create(event.getEpochNanos(), event.getName(), redactAttributes(event.getAttributes()));
        }

        @Override
        public StatusData getStatus() {
            return StatusData.create(super.getStatus().getStatusCode(), "");
        }

        @Override
        public Attributes getAttributes() {
            return attributes;
        }

        @Override
        public int getTotalAttributeCount() {
            return attributes.size() + droppedAttributes;
        }

        @Override
        public List<EventData> getEvents() {
            return events;
        }
    }
}
