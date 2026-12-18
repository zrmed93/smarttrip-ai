package com.smarttrip.booking.observability;

import io.micrometer.common.KeyValue;
import io.micrometer.observation.ObservationFilter;
import io.micrometer.tracing.exporter.SpanExportingPredicate;
import io.opentelemetry.sdk.trace.export.SpanExporter;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.server.observation.ServerRequestObservationContext;

/**
 * Distributed tracing (Micrometer Tracing over OpenTelemetry, OTLP to Grafana Tempo). Spring Boot creates the
 * tracer, the W3C propagator, the HTTP server and RabbitMQ listener spans and, when
 * OTEL_EXPORTER_OTLP_TRACES_ENDPOINT is set, the OTLP exporter (application.yml, management.tracing.*).
 * This class adds the SmartTrip rules on top:
 * <ul>
 *   <li>every span exporter is wrapped in {@link RedactingSpanExporter} (no user text leaves the JVM)</li>
 *   <li>/actuator requests (health probes, Prometheus scrapes) are not exported: they would be most of the
 *       traces and say nothing</li>
 *   <li>HTTP server spans carry the X-Request-Id as {@code smarttrip.request_id}, so a trace can be found from
 *       a log line or a client-reported id (Tempo: {@code { span.smarttrip.request_id = "..." }})</li>
 * </ul>
 * The exporter sends in the background with bounded queues and timeouts: a missing or slow collector never
 * blocks or fails a request, spans are just dropped.
 */
@Configuration(proxyBeanMethods = false)
public class TracingConfig {

    /**
     * Static: a BeanPostProcessor must exist before the beans it processes. Exporter beans change their concrete
     * type here, so inject them as {@link SpanExporter} (as Spring Boot does), never as OtlpHttpSpanExporter.
     */
    @Bean
    static BeanPostProcessor redactingSpanExporterPostProcessor() {
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String beanName) {
                return bean instanceof SpanExporter exporter && !(bean instanceof RedactingSpanExporter)
                        ? new RedactingSpanExporter(exporter)
                        : bean;
            }
        };
    }

    @Bean
    SpanExportingPredicate skipActuatorSpans() {
        return span -> !isActuator(span.getTags().get("http.url")) && !isActuator(span.getTags().get("uri"));
    }

    @Bean
    ObservationFilter requestIdOnHttpServerSpans() {
        // Runs when the observation stops, still inside RequestIdFilter (outermost filter), so the MDC holds the id.
        // High cardinality: a span attribute only, never a metric tag.
        return context -> {
            String requestId = RequestId.current();
            if (context instanceof ServerRequestObservationContext && requestId != null) {
                context.addHighCardinalityKeyValue(KeyValue.of(Spans.REQUEST_ID, requestId));
            }
            return context;
        };
    }

    static boolean isActuator(String path) {
        return path != null && (path.equals("/actuator") || path.startsWith("/actuator/"));
    }
}
