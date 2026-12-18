package com.smarttrip.booking.observability;

import io.micrometer.common.KeyValue;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationFilter;
import io.micrometer.tracing.Span;
import io.micrometer.tracing.exporter.FinishedSpan;
import io.micrometer.tracing.exporter.SpanExportingPredicate;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.sdk.common.CompletableResultCode;
import io.opentelemetry.sdk.testing.exporter.InMemorySpanExporter;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.export.SpanExporter;
import org.junit.jupiter.api.Test;
import org.springframework.http.server.observation.ServerRequestObservationContext;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** The span data policy at the export chokepoint, and the TracingConfig rules around it. */
class RedactingSpanExporterTest {

    private static final String SECRET = "I am travelling to Djerba with my wife Leila";

    /** A failed request span the way Micrometer records it: exception message in the status and the event. */
    private SpanData leakySpan() {
        TestTracing tracing = new TestTracing();
        Span span = tracing.tracer.nextSpan().name("http post /api/core/bookings").start();
        span.tag("http.url", "/api/core/bookings?note=" + SECRET);
        span.tag("url.query", "note=" + SECRET);
        span.tag("gen_ai.input.messages", SECRET);
        span.tag("uri", "/api/core/bookings");
        span.tag("smarttrip.request_id", "req-1");
        span.tag("db.statement", "x".repeat(2000));
        span.error(new IllegalArgumentException("JSON parse error: Unrecognized token '" + SECRET + "'"));
        span.end();
        return tracing.finished().getFirst();
    }

    @Test
    void removesUserTextFromStatusExceptionEventsQueryStringsAndGenAiContent() {
        SpanData original = leakySpan();
        assertThat(original.getStatus().getDescription()).contains("Djerba"); // what Micrometer would have exported

        SpanData redacted = RedactingSpanExporter.redact(original);

        assertThat(TestTracing.allText(List.of(redacted))).doesNotContain("Djerba", "Leila");
        assertThat(redacted.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(redacted.getStatus().getDescription()).isEmpty();
        assertThat(redacted.getAttributes().get(AttributeKey.stringKey("http.url"))).isEqualTo("/api/core/bookings");
        assertThat(redacted.getAttributes().get(AttributeKey.stringKey("url.query"))).isNull();
        assertThat(redacted.getAttributes().get(AttributeKey.stringKey("gen_ai.input.messages"))).isNull();
        assertThat(redacted.getEvents()).singleElement().satisfies(event -> {
            assertThat(event.getName()).isEqualTo("exception");
            assertThat(event.getAttributes().asMap()).containsOnlyKeys(AttributeKey.stringKey("exception.type"));
        });
    }

    @Test
    void keepsIdsRoutesAndTheTraceIdentityAndCapsLongValues() {
        SpanData original = leakySpan();
        SpanData redacted = RedactingSpanExporter.redact(original);

        assertThat(redacted.getName()).isEqualTo("http post /api/core/bookings");
        assertThat(redacted.getTraceId()).isEqualTo(original.getTraceId());
        assertThat(redacted.getSpanId()).isEqualTo(original.getSpanId());
        assertThat(redacted.getAttributes().get(AttributeKey.stringKey("uri"))).isEqualTo("/api/core/bookings");
        assertThat(redacted.getAttributes().get(AttributeKey.stringKey("smarttrip.request_id"))).isEqualTo("req-1");
        assertThat(redacted.getAttributes().get(AttributeKey.stringKey("db.statement"))).hasSize(RedactingSpanExporter.MAX_VALUE_LENGTH);
    }

    @Test
    void theRealExporterOnlyReceivesRedactedSpans() {
        InMemorySpanExporter sink = InMemorySpanExporter.create();
        CompletableResultCode result = new RedactingSpanExporter(sink).export(List.of(leakySpan()));

        assertThat(result.isSuccess()).isTrue();
        assertThat(TestTracing.allText(sink.getFinishedSpanItems())).doesNotContain("Djerba");
    }

    @Test
    void everySpanExporterBeanIsWrappedOnce() throws Exception {
        var postProcessor = TracingConfig.redactingSpanExporterPostProcessor();
        SpanExporter otlp = InMemorySpanExporter.create();

        Object wrapped = postProcessor.postProcessAfterInitialization(otlp, "otlpHttpSpanExporter");
        assertThat(wrapped).isInstanceOf(RedactingSpanExporter.class);
        assertThat(((RedactingSpanExporter) wrapped).delegate()).isSameAs(otlp);
        assertThat(postProcessor.postProcessAfterInitialization(wrapped, "again")).isSameAs(wrapped);
        assertThat(postProcessor.postProcessAfterInitialization("not an exporter", "other")).isEqualTo("not an exporter");
    }

    @Test
    void actuatorSpansAreNotExported() {
        SpanExportingPredicate predicate = new TracingConfig().skipActuatorSpans();
        assertThat(predicate.isExportable(finished(Map.of("http.url", "/actuator/health/readiness")))).isFalse();
        assertThat(predicate.isExportable(finished(Map.of("uri", "/actuator/prometheus")))).isFalse();
        assertThat(predicate.isExportable(finished(Map.of("http.url", "/api/core/bookings")))).isTrue();
        assertThat(predicate.isExportable(finished(Map.of()))).isTrue();
    }

    @Test
    void httpServerSpansGetTheRequestId() {
        ObservationFilter filter = new TracingConfig().requestIdOnHttpServerSpans();
        ServerRequestObservationContext http = new ServerRequestObservationContext(new MockHttpServletRequest(), new MockHttpServletResponse());
        Observation.Context other = new Observation.Context();

        try (RequestId.Scope ignored = RequestId.scope("req-55")) {
            filter.map(http);
            filter.map(other);
        }

        assertThat(http.getHighCardinalityKeyValue(Spans.REQUEST_ID)).isEqualTo(KeyValue.of(Spans.REQUEST_ID, "req-55"));
        assertThat(http.getLowCardinalityKeyValue(Spans.REQUEST_ID)).as("never a metric tag").isNull();
        assertThat(other.getHighCardinalityKeyValue(Spans.REQUEST_ID)).isNull();
    }

    private static FinishedSpan finished(Map<String, String> tags) {
        FinishedSpan span = mock(FinishedSpan.class);
        when(span.getTags()).thenReturn(tags);
        return span;
    }
}
