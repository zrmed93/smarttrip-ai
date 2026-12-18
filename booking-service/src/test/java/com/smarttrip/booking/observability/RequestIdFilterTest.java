package com.smarttrip.booking.observability;

import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;

class RequestIdFilterTest {

    private final RequestIdFilter filter = new RequestIdFilter();

    /** Runs the filter and returns the MDC request id seen by the rest of the chain. */
    private String run(MockHttpServletRequest request, MockHttpServletResponse response) throws Exception {
        AtomicReference<String> seen = new AtomicReference<>();
        FilterChain chain = (req, res) -> seen.set(MDC.get(RequestId.MDC_KEY));
        filter.doFilter(request, response, chain);
        return seen.get();
    }

    @Test
    void adoptsTheGatewayRequestIdAndEchoesIt() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/core/bookings");
        request.addHeader("X-Request-Id", "0f8fad5b-d9cb-469f-a165-70867728950e");
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertThat(run(request, response)).isEqualTo("0f8fad5b-d9cb-469f-a165-70867728950e");
        assertThat(response.getHeader("X-Request-Id")).isEqualTo("0f8fad5b-d9cb-469f-a165-70867728950e");
        assertThat(MDC.get(RequestId.MDC_KEY)).isNull(); // cleared after the request
    }

    @Test
    void generatesAnIdWhenTheHeaderIsMissing() throws Exception {
        MockHttpServletResponse response = new MockHttpServletResponse();

        String seen = run(new MockHttpServletRequest("GET", "/api/core/hotels"), response);

        assertThat(seen).matches("[0-9a-f-]{36}");
        assertThat(response.getHeader("X-Request-Id")).isEqualTo(seen);
    }

    @Test
    void replacesAnUnsafeIdInsteadOfLoggingIt() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/core/hotels");
        request.addHeader("X-Request-Id", "abc\nFORGED LOG LINE");

        String seen = run(request, new MockHttpServletResponse());

        assertThat(seen).matches("[0-9a-f-]{36}");
    }

    @Test
    void sanitizeAcceptsGatewayIdsOnly() {
        assertThat(RequestId.sanitize("5f2b9c0e1a7d4c3b8e6f5a4d3c2b1a09")).isEqualTo("5f2b9c0e1a7d4c3b8e6f5a4d3c2b1a09");
        assertThat(RequestId.sanitize("a b")).isNull();
        assertThat(RequestId.sanitize("x".repeat(129))).isNull();
        assertThat(RequestId.sanitize(42)).isNull();
        assertThat(RequestId.sanitize(null)).isNull();
    }

    @Test
    void scopeRestoresThePreviousValue() {
        try (RequestId.Scope outer = RequestId.scope("outer")) {
            try (RequestId.Scope inner = RequestId.scope("inner")) {
                assertThat(RequestId.current()).isEqualTo("inner");
            }
            assertThat(RequestId.current()).isEqualTo("outer");
            try (RequestId.Scope none = RequestId.scope(null)) {
                assertThat(RequestId.current()).isEqualTo("outer");
            }
        }
        assertThat(RequestId.current()).isNull();
    }
}
