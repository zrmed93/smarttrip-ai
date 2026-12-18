package com.smarttrip.booking.observability;

import com.smarttrip.booking.entity.OutboxEvent;
import io.micrometer.tracing.Span;
import io.micrometer.tracing.TraceContext;
import io.micrometer.tracing.Tracer;
import io.micrometer.tracing.propagation.Propagator;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Carries the W3C trace context through the Transactional Outbox, so one trace spans
 * POST /api/core/bookings -> outbox -> RabbitMQ -> ai-service -> booking.briefed -> booking-service.
 * <ol>
 *   <li>{@code OutboxWriter} stores the traceparent of the current span (the HTTP request) in
 *       outbox_events.headers, next to x-request-id: the relay publishes later, on a scheduler thread
 *       where that span is long gone.</li>
 *   <li>{@code OutboxRelay} opens a PRODUCER span "publish &lt;routingKey&gt;" whose parent is the stored
 *       context, and sends ITS traceparent in the AMQP headers; ai-service's consumer span is its child.
 *       A retried row gets one span per attempt, all in the original trace.</li>
 * </ol>
 * With tracing disabled (no Tracer bean) every method is a no-op.
 */
@Component
public class OutboxTracing {

    /** Headers written by the W3C propagator; replaced, never forwarded, when a row is published. */
    static final List<String> TRACE_HEADERS = List.of("traceparent", "tracestate");

    private final Tracer tracer;
    private final Propagator propagator;

    @Autowired
    public OutboxTracing(ObjectProvider<Tracer> tracer, ObjectProvider<Propagator> propagator) {
        this(tracer.getIfAvailable(() -> Tracer.NOOP), propagator.getIfAvailable(() -> Propagator.NOOP));
    }

    public OutboxTracing(Tracer tracer, Propagator propagator) {
        this.tracer = tracer;
        this.propagator = propagator;
    }

    /** For tests that do not look at tracing. */
    public static OutboxTracing noop() {
        return new OutboxTracing(Tracer.NOOP, Propagator.NOOP);
    }

    /** traceparent (and tracestate) of the current span; empty outside a traced request. */
    public Map<String, String> currentTraceHeaders() {
        Map<String, String> headers = new LinkedHashMap<>();
        TraceContext context = tracer.currentTraceContext().context();
        if (context != null) {
            propagator.inject(context, headers, Map::put);
        }
        return headers;
    }

    /**
     * Starts the PRODUCER span of one publish attempt, as a child of the trace context stored with the row
     * (a row written outside any trace starts a new one). Ids and counters only, never the payload.
     */
    public Span startPublishSpan(OutboxEvent row, Map<String, String> storedHeaders, String exchange, String requestId) {
        Span.Builder builder = propagator.extract(storedHeaders, (carrier, key) -> carrier.get(key))
                .name("publish " + row.getRoutingKey())
                .kind(Span.Kind.PRODUCER)
                .remoteServiceName("rabbitmq")
                .tag("messaging.system", "rabbitmq")
                .tag("messaging.operation.type", "send")
                .tag("messaging.operation.name", "publish")
                .tag("messaging.destination.name", exchange)
                .tag("messaging.rabbitmq.destination.routing_key", row.getRoutingKey())
                .tag("messaging.message.id", row.getEventId().toString())
                .tag(Spans.EVENT_ID, row.getEventId().toString())
                .tag(Spans.BOOKING_REF, row.getAggregateRef())
                .tag("smarttrip.outbox.attempt", row.getAttempts() + 1L)
                // Time the event waited in the outbox (relay lag, broker outages) before this attempt.
                .tag("smarttrip.outbox.wait_ms", Math.max(0, Duration.between(row.getCreatedAt(), Instant.now()).toMillis()));
        if (requestId != null) {
            builder = builder.tag(Spans.REQUEST_ID, requestId);
        }
        return builder.start();
    }

    /** Replaces the stored (HTTP) trace headers with the publish span's own context. */
    public void injectInto(Span span, MessageProperties properties) {
        TRACE_HEADERS.forEach(properties.getHeaders()::remove);
        propagator.inject(span.context(), properties.getHeaders(), Map::put);
    }

    /** Makes the span current (traceId/spanId in the MDC of the log lines written meanwhile). */
    public Tracer.SpanInScope inScope(Span span) {
        return tracer.withSpan(span);
    }
}
