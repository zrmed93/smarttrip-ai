package com.smarttrip.booking.observability;

import org.slf4j.MDC;

import java.util.regex.Pattern;

/**
 * Correlation id (X-Request-Id) of the current unit of work, kept in the SLF4J MDC under "requestId" so
 * every log line prints it (logging.pattern.correlation) and the structured JSON formats include it.
 * <ul>
 *   <li>HTTP: {@link RequestIdFilter} adopts the gateway's header (or generates one) for the request thread.</li>
 *   <li>Outbox: {@code OutboxWriter} stores the MDC value with the event; the relay sends it as the AMQP header
 *       {@code x-request-id}.</li>
 *   <li>AMQP: listeners open {@link #scope} with the message's {@code x-request-id} while they process it.</li>
 * </ul>
 */
public final class RequestId {

    /** HTTP header set by the gateway (and by the Angular app before it). */
    public static final String HTTP_HEADER = "X-Request-Id";
    /** AMQP header, lowercase, the same name ai-service reads and writes. */
    public static final String AMQP_HEADER = "x-request-id";
    /** MDC key, printed by logging.pattern.correlation. */
    public static final String MDC_KEY = "requestId";

    /** UUIDs, nginx $request_id (32 hex chars) and similar ids; anything else could forge log lines or headers. */
    private static final Pattern SAFE = Pattern.compile("[A-Za-z0-9._:-]{1,128}");

    private RequestId() {
    }

    /** @return the value if it is safe to log and forward, else null */
    public static String sanitize(Object value) {
        return value instanceof String s && SAFE.matcher(s).matches() ? s : null;
    }

    /** @return the request id of the current thread, or null outside a request or message */
    public static String current() {
        return MDC.get(MDC_KEY);
    }

    /**
     * Puts the id in the MDC until the returned scope is closed (try-with-resources), then restores the
     * previous value. A null id leaves the MDC unchanged.
     */
    public static Scope scope(String requestId) {
        String previous = MDC.get(MDC_KEY);
        if (requestId == null) {
            return () -> { };
        }
        MDC.put(MDC_KEY, requestId);
        return () -> {
            if (previous == null) {
                MDC.remove(MDC_KEY);
            } else {
                MDC.put(MDC_KEY, previous);
            }
        };
    }

    /** An MDC scope; close() never throws. */
    @FunctionalInterface
    public interface Scope extends AutoCloseable {
        @Override
        void close();
    }
}
