package com.smarttrip.booking.config;

import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.servers.Server;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.List;

/** Swagger UI: http://localhost:8080/api/core/swagger-ui.html (or via the gateway on port 80). */
@Configuration
public class OpenApiConfig {

    @Bean
    OpenAPI bookingServiceOpenApi() {
        return new OpenAPI()
                .info(new Info()
                        .title("SmartTrip AI - Booking Service API")
                        .version("v1")
                        .description("""
                                Hotels, the demo user's wallet and bookings. Amounts are in TND.

                                POST /bookings debits the wallet in one transaction and, after commit, publishes a \
                                BookingConfirmedEvent to RabbitMQ (exchange `smarttrip.events`, routing key \
                                `booking.confirmed`). ai-service then fills `aiBriefing` asynchronously.

                                Errors use RFC 7807 `application/problem+json`."""))
                // Relative URL: "Try it out" works both directly (8080) and through the gateway.
                .servers(List.of(new Server().url("/").description("Current host")));
    }
}
