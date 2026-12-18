package com.smarttrip.booking.observability;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.UUID;

/**
 * First filter of every request: adopts the gateway's X-Request-Id (a missing or unsafe value is replaced by
 * a new UUID, so a direct call is traceable too), echoes it in the response and keeps it in the MDC for the
 * duration of the request.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class RequestIdFilter extends OncePerRequestFilter {

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String requestId = RequestId.sanitize(request.getHeader(RequestId.HTTP_HEADER));
        if (requestId == null) {
            requestId = UUID.randomUUID().toString();
        }
        response.setHeader(RequestId.HTTP_HEADER, requestId);
        try (RequestId.Scope ignored = RequestId.scope(requestId)) {
            chain.doFilter(request, response);
        }
    }
}
