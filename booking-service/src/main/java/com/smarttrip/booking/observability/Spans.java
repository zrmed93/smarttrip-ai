package com.smarttrip.booking.observability;

import io.micrometer.tracing.Span;
import io.micrometer.tracing.Tracer;

/**
 * Span conventions shared by the outbox relay and the AMQP listener.
 * <p>
 * Data policy: spans carry ids (eventId, bookingRef, X-Request-Id), routing keys, enums and counts only:
 * never an event payload, a traveller name, a briefing or an exception message. RedactingSpanExporter
 * enforces the same rules on export.
 */
public final class Spans {

    public static final String REQUEST_ID = "smarttrip.request_id";
    public static final String EVENT_ID = "smarttrip.event_id";
    public static final String BOOKING_REF = "smarttrip.booking_ref";
    public static final String OUTCOME = "smarttrip.outcome";
    public static final String ERROR_TYPE = "error.type";

    private Spans() {
    }

    /**
     * Marks the span failed with a fixed error category: status ERROR and {@code error.type}. The recorded
     * exception is a stackless {@link Failure} whose message is the category itself, so nothing else leaks.
     */
    public static void markError(Span span, String errorType) {
        span.tag(ERROR_TYPE, errorType);
        span.error(new Failure(errorType));
    }

    /** Tags the current span, if any (no-op when tracing is off or outside a traced unit of work). */
    public static void tagCurrent(Tracer tracer, String key, String value) {
        Span span = tracer.currentSpan();
        if (span != null && value != null) {
            span.tag(key, value);
        }
    }

    /** Marks the current span failed, if any. */
    public static void markCurrentError(Tracer tracer, String errorType) {
        Span span = tracer.currentSpan();
        if (span != null) {
            markError(span, errorType);
        }
    }

    /** A failure category recorded on a span, without a stack trace. */
    public static final class Failure extends RuntimeException {
        public Failure(String category) {
            super(category, null, false, false);
        }
    }
}
