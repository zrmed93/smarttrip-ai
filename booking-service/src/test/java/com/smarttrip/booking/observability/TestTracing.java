package com.smarttrip.booking.observability;

import io.micrometer.tracing.Tracer;
import io.micrometer.tracing.otel.bridge.OtelCurrentTraceContext;
import io.micrometer.tracing.otel.bridge.OtelPropagator;
import io.micrometer.tracing.otel.bridge.OtelTracer;
import io.micrometer.tracing.otel.bridge.Slf4JEventListener;
import io.micrometer.tracing.propagation.Propagator;
import io.opentelemetry.api.trace.propagation.W3CTraceContextPropagator;
import io.opentelemetry.context.propagation.ContextPropagators;
import io.opentelemetry.sdk.testing.exporter.InMemorySpanExporter;
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.export.SimpleSpanProcessor;

import java.util.List;

/**
 * The production tracing stack (Micrometer Tracing over the OpenTelemetry SDK, W3C propagation, MDC listener)
 * with finished spans kept in memory, for unit tests.
 */
public final class TestTracing {

    /** A sampled W3C traceparent from an upstream service. */
    public static final String UPSTREAM_TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
    public static final String UPSTREAM_SPAN_ID = "00f067aa0ba902b7";
    public static final String UPSTREAM_TRACEPARENT = "00-" + UPSTREAM_TRACE_ID + "-" + UPSTREAM_SPAN_ID + "-01";

    public final InMemorySpanExporter spans = InMemorySpanExporter.create();
    public final Tracer tracer;
    public final Propagator propagator;

    public TestTracing() {
        SdkTracerProvider provider = SdkTracerProvider.builder().addSpanProcessor(SimpleSpanProcessor.create(spans)).build();
        io.opentelemetry.api.trace.Tracer otel = provider.get("test");
        Slf4JEventListener mdc = new Slf4JEventListener();
        this.tracer = new OtelTracer(otel, new OtelCurrentTraceContext(), mdc::onEvent);
        this.propagator = new OtelPropagator(ContextPropagators.create(W3CTraceContextPropagator.getInstance()), otel);
    }

    public OutboxTracing outboxTracing() {
        return new OutboxTracing(tracer, propagator);
    }

    public List<SpanData> finished() {
        return spans.getFinishedSpanItems();
    }

    public SpanData named(String name) {
        return finished().stream().filter(s -> s.getName().equals(name)).findFirst()
                .orElseThrow(() -> new AssertionError("no span \"" + name + "\" in " + finished().stream().map(SpanData::getName).toList()));
    }

    /** Every string a span carries (name, attributes, events, status), to assert what never appears in it. */
    public static String allText(List<SpanData> spans) {
        StringBuilder text = new StringBuilder();
        for (SpanData s : spans) {
            text.append(s.getName()).append(s.getAttributes()).append(s.getStatus());
            s.getEvents().forEach(e -> text.append(e.getName()).append(e.getAttributes()));
        }
        return text.toString();
    }
}
