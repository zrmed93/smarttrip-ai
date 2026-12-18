---
name: add-domain-event
description: Add a new RabbitMQ integration event end to end in SmartTrip (booking-service producer -> smarttrip.events -> ai-service consumer, with DLQ, idempotency and tests). Use when the user asks to publish, emit, consume or add an event such as booking.cancelled, wallet.debited or a new routing key.
---

# Add a domain event end to end

Follow section 6 ("Microservices Conventions") of CLAUDE.md. Two reference implementations exist; copy the one matching the direction, don't invent a new shape:
- Java -> Node: `booking.confirmed` (sections 1 and 2 below)
- Node -> Java: `booking.briefed` (ai-service `src/rabbitmq/booking-events.publisher.ts` publishes through `AmqpConnection.publish()` with publisher confirms; booking-service `messaging/BookingBriefedListener.java` consumes with manual acks, Bean Validation and a 3-attempt backoff; `service/BookingBriefingService.java` holds the idempotent write)

Reference files:
- booking-service: `event/BookingConfirmedEvent.java`, `messaging/BookingEventPublisher.java` (event -> outbox), `messaging/OutboxWriter.java`, `messaging/OutboxRelay.java`, `config/RabbitMqConfig.java`, `config/MessagingProperties.java`, `src/main/resources/application.yml` (`smarttrip.messaging.*`)
- ai-service: `src/rabbitmq/amqp-connection.service.ts` (shared connection, reconnect, `assertEventQueue`, confirm-channel `publish`), `src/rabbitmq/booking-confirmed.consumer.ts`, `src/rabbitmq/briefing.service.ts` (zod schema + idempotent handler), `src/rabbitmq/processed-events.store.ts` (eventId inbox in ai_db), `src/rabbitmq/rabbitmq.module.ts`, `src/config/app-config.ts` (`EventRoute` per event)
- tests: booking-service `BookingFlowIT`, `messaging/BookingBriefedListenerTest`; ai-service `src/rabbitmq/booking-confirmed.consumer.spec.ts` (`npm test`)

## 0. Agree on the contract first

Before writing code, state:
- Routing key `<aggregate>.<pastTenseVerb>`, event class `<Aggregate><PastTenseVerb>Event`, queue `smarttrip.<aggregate>.<verb>`, DLQ routing key `<routingKey>.dead`
- Payload fields: `eventId` (UUID) always first, then the minimum the consumer needs (prefer IDs/refs over copying whole entities)
- What the consumer does, and its **idempotency guard** (a state check such as `WHERE x IS NULL`, or eventId de-duplication)
- Which failures are permanent (go straight to the DLQ) and which are transient (retry with backoff, then DLQ)

If any of these are unclear, ask the user.

## 1. booking-service (producer)

1. Add a `record` in `event/` with `UUID eventId` plus the payload fields. Javadoc: exchange, routing key, idempotency key.
2. Add the queue and routing-key names to `MessagingProperties` and to `application.yml` under `smarttrip.messaging`.
3. In `RabbitMqConfig`, declare the durable quorum queue with `.quorum()`, `.deliveryLimit(p.deliveryLimit())`, `deadLetterExchange(smarttrip.dlx)` and `deadLetterRoutingKey(<key>.dead)`, bind it to `smarttrip.events`, and bind the DLQ to `smarttrip.dlx` with `<key>.dead`. Update the topology comment.
4. Record the event from the `@Transactional` service method through the Transactional Outbox. Add a method to `BookingEventPublisher` (or a sibling `<Aggregate>EventPublisher`) that calls `OutboxWriter.append(eventId, "<Aggregate><PastTenseVerb>", routingKey, businessRef, event)`. The row commits or rolls back with the business change. `OutboxRelay` publishes it unchanged, with messageId = eventId, PERSISTENT, header `eventType`, `x-request-id`, `traceparent` (OutboxWriter stores the request's trace context, the relay's publish span continues it), no `__TypeId__`, confirms and `mandatory=true`. The relay needs no per-event code.
5. Never call `RabbitTemplate` from business code, and never use `@TransactionalEventListener(AFTER_COMMIT)` publishing: that loses the event if the broker is down.

## 2. ai-service (consumer)

1. Add a zod schema mirroring the Java record exactly: `eventId: z.uuid()`, with optional fields as `.nullish()`. Export the inferred type.
2. Add queue and routing-key config in `app-config.ts` (env var with a default matching application.yml).
3. Add a handler service with an idempotent `process(event)` that returns an outcome string (e.g. `'updated' | 'already-processed'`). Throw a dedicated error class for permanent failures. Wrap transient calls (LLM, HTTP) in `withRetry` / `fetchWithRetry`.
4. Add a consumer modelled on `BookingConfirmedConsumer`: register a `ChannelSetup` with `AmqpConnection` from the constructor and call `assertEventQueue`. Assert **the same queue arguments** as booking-service (`x-queue-type: quorum`, `x-delivery-limit`, DLX; `assertEventQueue` already does this, and `RabbitMqConfigTest` / `amqp-connection.service.spec.ts` pin them), use prefetch, `noAck: false`, ack on success or duplicate, and `nack(msg, false, false)` on malformed JSON, schema failure or processing failure. Never requeue=true.
5. Register the handler and consumer in `RabbitMqModule`. Expose connection status in health if it's a new connection.
6. Log `eventId` plus the business ref on every outcome line.
7. Tracing: run the handler inside `withSpan('process <routingKey>', { kind: SpanKind.CONSUMER, parent: extractTraceContext(msg.properties.headers), attributes })` (src/tracing/spans.ts), set `smarttrip.event_id`, `smarttrip.booking_ref` (or the business ref) and `smarttrip.outcome`, and use `markError(span, error, '<BoundedType>')`. Never put payload fields that carry user or model text on the span. In a Java `@RabbitListener` the span comes from Spring (observation-enabled); tag it with `Spans.tagCurrent` / `Spans.markCurrentError`. `AmqpConnection.publish` already injects `traceparent`.

## 3. Tests (required)

- booking-service unit test: the service publishes exactly one event with the correct fields, and none on rollback or validation failure.
- booking-service IT (Testcontainers): the message arrives on the queue with messageId = eventId (the relay is asynchronous: wait for it), and the outbox row is marked published.
- ai-service: happy path; duplicate delivery returns the "already" outcome with no second side effect; an invalid payload is nacked without requeue.
- Tracing (ai-service, `installTestTracing()` from src/testing/tracing.ts): the consumer span continues an upstream `traceparent`, and no payload text appears in any span.

## 4. Verify and document

1. `cd booking-service && ./mvnw clean package` (Windows: `mvnw.cmd`)
2. `cd ai-service && npm run build` (and `npm test` if present)
3. Update the README: RabbitMQ event-flow diagram and the event table (routing key, queue, producer, consumer, payload).
4. Add any new env vars to `docker-compose.yml` and `.env.example`.
5. Optional manual check: `docker compose up`, trigger the producer endpoint, and watch the queue and DLQ at http://localhost:15672.
