Project: SmartTrip AI (Event-Driven Polyglot Microservices Travel & Expense Concierge)


1. System Architecture & Tech Stack (Strict)

• Monorepo Layout:
	•  /frontend: Angular 22 (latest @angular/cli@latest, Standalone components, Signals, Zoneless, Tailwind CSS)
	• /ai-service: Node.js 22+, TypeScript, NestJS (@nestjs/core, @nestjs/common, @nestjs/platform-express; modular AiModule / DocumentsModule / RabbitMqModule, global prefix api/ai), Vercel AI SDK (ai), @ai-sdk/google (Gemini free tier), zod, pdf-parse, pg, amqplib, @qdrant/js-client-rest
	• /booking-service: Java 21, Spring Boot 4.x (Jackson 3), Spring Web MVC, Spring Data JPA, Spring AMQP (RabbitMQ, spring-boot-starter-rabbitmq), PostgreSQL Driver, Maven
	• /db: PostgreSQL 16, database-per-service on one server: 00-create-databases.sh creates booking_db (role booking_user) and ai_db (role ai_user, pgvector extension) with CONNECT revoked from PUBLIC, then loads init.sql (booking schema + seed) into booking_db as booking_user
	• /k8s: Kubernetes manifests (kustomize; StatefulSets for postgres and a 3-node rabbitmq cluster, Deployments + probes, ingress-nginx replacing the gateway). Render with kubectl kustomize --load-restrictor LoadRestrictionsNone k8s (the postgres-init ConfigMap is generated from /db).
	• /sample-docs: Corporate_Travel_Policy_2026.pdf, the demo policy for RAG
	• Vector store (swappable, VECTOR_STORE=pgvector|qdrant): RAG embeddings of travel-policy chunks are owned by ai-service. Default pgvector = table document_chunks in ai_db; optional qdrant = collection policy_chunks in Qdrant (polyglot persistence) via @qdrant/js-client-rest
	• /observability: Prometheus scrape config + alert rules, Grafana Tempo config (tempo/tempo.yaml), Grafana provisioning (Prometheus + Tempo datasources) + the "SmartTrip overview" dashboard
	• /gateway: Nginx reverse proxy (API Gateway pattern) routing /api/ai/* -> ai-service and /api/core/* -> booking-service
• Infrastructure (docker-compose.yml):
	• postgres (pgvector/pgvector:pg16), rabbitmq (rabbitmq:3-management-alpine on 5672 & 15672), qdrant (qdrant/qdrant on 6333 & 6334, optional compose profile "qdrant"), booking-service, ai-service, frontend, gateway, prometheus (9090), tempo (grafana/tempo, 3200 query + 4318 OTLP/HTTP) and grafana (3001) (optional compose profile "observability").
• Constraints:
	• Do NOT add Redis, Kafka, or Python.
	• Do NOT build authentication/login flows; use a pre-seeded demo user (userId = 1, Ahmed Ben Ali, balance 1500.00 TND).
	• Use Google Gemini API (gemini-3.5-flash for chat/tools/JSON, gemini-embedding-001 with outputDimensionality 768 for vectors; gemini-2.5-flash is closed to new API keys and text-embedding-004 is retired).

2. Software Design Patterns to Implement Explicitly

• Strategy Pattern (ai-service): Create an LLMProviderStrategy interface with GeminiProvider (default) and FallbackMockProvider, injected via NestJS DI (injection token), so LLM backends are swappable without modifying business logic.
• Strategy Pattern (ai-service vector store): a VectorStore interface (VECTOR_STORE token) with PgVectorStore (default) and QdrantVectorStore, selected by VECTOR_STORE=pgvector|qdrant in VectorStoreModule. DocumentsService depends only on the interface. pgvector: atomic per-document replace in one SQL transaction; Qdrant: deterministic point ids (overwrite in place, then delete surplus chunks).
• Repository & DTO Pattern (booking-service): Strictly separate JPA Entities (Hotel, UserWallet, Booking) from public REST Request/Response DTOs.
• Event-Driven Choreography & Idempotency (booking-service -> RabbitMQ -> ai-service):
	• When a booking is confirmed (POST /api/core/bookings), Spring Boot deducts the wallet balance inside a @Transactional block and records a BookingConfirmedEvent (with unique eventId) in the Transactional Outbox (booking_db.outbox_events, same transaction); the outbox relay publishes it to RabbitMQ exchange smarttrip.events (routingKey = booking.confirmed).
	• ai-service consumes booking.confirmed idempotently (eventId recorded in ai_db.processed_events), generates an AI packing & local travel briefing via Gemini from the event payload alone, and publishes BookingBriefedEvent (routingKey = booking.briefed, queue smarttrip.booking.briefed). booking-service consumes it and stores bookings.ai_briefing (UPDATE ... WHERE ai_briefing IS NULL). Failed messages go to the Dead Letter Queue (smarttrip.dlq).
• Retry / Resilience Pattern (ai-service): Wrap HTTP tool calls to booking-service in a reusable fetchWithRetry helper (3 attempts, exponential backoff).

3. Database Schema (/db/init.sql)

• init.sql contains only booking-service's schema (booking_db). ai-service creates its own tables in ai_db at startup: processed_events (event_id UUID PRIMARY KEY, event_type, business_ref, processed_at) and its vector store:
	• VECTOR_STORE=pgvector (default): CREATE EXTENSION IF NOT EXISTS vector; document_chunks (id SERIAL PRIMARY KEY, filename TEXT, content TEXT, embedding vector(768)) with an HNSW cosine index.
	• VECTOR_STORE=qdrant: collection policy_chunks, one 768-dim Cosine vector per chunk, payload { filename, chunkIndex, content }, payload indexes on filename and chunkIndex.
• hotels (id SERIAL PRIMARY KEY, name TEXT, city TEXT, stars INT, price_per_night DECIMAL(10,2), free_cancellation BOOLEAN)
• outbox_events (id BIGSERIAL PRIMARY KEY, event_id UUID UNIQUE, event_type, routing_key, aggregate_ref, payload JSONB, headers JSONB, created_at, published_at NULL, attempts, next_attempt_at, last_error; partial index on pending rows). init.sql runs only on an empty volume, so later booking_db tables must use idempotent DDL that booking-service also applies at startup (spring.sql.init, classpath:db/outbox-schema.sql, kept identical to init.sql by OutboxSchemaDriftTest).
• user_wallets (user_id INT PRIMARY KEY, full_name TEXT, balance DECIMAL(10,2))
• bookings (id SERIAL PRIMARY KEY, booking_ref UUID UNIQUE, user_id INT, hotel_id INT, nights INT, total_cost DECIMAL(10,2), status TEXT, ai_briefing TEXT, created_at TIMESTAMP DEFAULT NOW())
• Seed 8 realistic Tunisian hotels (Tunis, Hammamet, Sousse, Djerba) with prices between 140 TND and 420 TND/night, and user_id = 1 with 1500.00 TND.

4. Service Endpoints

• booking-service (Port 8080):
	• GET /api/core/hotels?city=&maxPrice=
	• GET /api/core/wallets/{userId}
	• POST /api/core/bookings -> validates balance, deducts funds, saves booking, publishes booking.confirmed to RabbitMQ.
	• GET /api/core/bookings/{userId} -> returns bookings including async ai_briefing.
• ai-service (Port 3000):
	• POST /api/ai/documents/upload -> validates (real PDF, <= 5 MB, optional X-Upload-Key), parses PDF, strips control characters, chunks text (500 chars, 50 overlap), embeds via Gemini, stores the chunks in the configured VectorStore (pgvector document_chunks or Qdrant policy_chunks); re-uploading a file replaces its chunks.
	• POST /api/ai/chat -> Vercel AI SDK streamText with 3 tools: searchTravelPolicy(query), searchHotels(city, maxPrice), and getWalletBalance(userId).
	• POST /api/ai/itinerary -> Vercel AI SDK generateObject + Zod returning { destination, hotelId, hotelName, nights, totalCostTND, withinBudget, policyViolationReason, days: [{ day, title, activities, estimatedCost }] }.
• frontend (Port 4200):
	• Left column: Live Travel Wallet Card, PDF Policy Uploader, My Trips list (showing async AI Briefing badge once RabbitMQ worker completes).
	• Right column: Streaming AI Chat + "Generate Official Itinerary" button rendering typed JSON cards + "Confirm & Pay with Wallet" button.

5. Documentation & Quality

• Build and verify each service (mvn clean package, npm run build) before moving to the next milestone.
• Generate a comprehensive README.md with an ASCII System Architecture diagram, Design Patterns breakdown, RabbitMQ event flow, and docker compose up instructions.

6. Microservices Conventions (apply to every change)

• Service boundaries & data ownership:
	• booking-service owns booking_db (hotels, user_wallets, bookings); ai-service owns ai_db (document_chunks, processed_events) or the Qdrant collection policy_chunks.
	• No cross-service DB access, no exceptions: each service has credentials for its own database only. ai-service returns the briefing as a booking.briefed event; booking-service is the only writer of bookings. To share data, publish an event (carry what the consumer needs in the payload) or call a REST endpoint.
	• Services communicate only via REST through the gateway (/api/core/*, /api/ai/*) or via RabbitMQ events. ai-service reads booking data over REST tools, never by joining booking tables for business logic.
• Messaging contracts (RabbitMQ):
	• All integration events go to topic exchange smarttrip.events. Routing key = <aggregate>.<pastTenseVerb> (booking.confirmed, booking.cancelled). Event class = <Aggregate><PastTenseVerb>Event.
	• Every event carries a unique eventId (UUID), also set as the AMQP message-id; AMQP header eventType = <Aggregate><PastTenseVerb>; delivery mode PERSISTENT; strip __TypeId__ (consumer is Node.js).
	• One durable queue per consumer per event: smarttrip.<aggregate>.<verb>, with x-dead-letter-exchange = smarttrip.dlx and x-dead-letter-routing-key = <routingKey>.dead, bound to smarttrip.dlq.
	• Every queue (event queues and smarttrip.dlq) is a quorum queue (x-queue-type = quorum, Raft-replicated); event queues also set x-delivery-limit = 10 (smarttrip.messaging.delivery-limit = QUORUM_DELIVERY_LIMIT in app-config.ts; not an env var, both sides must match). Never declare classic, exclusive, auto-delete or non-durable queues, or classic-only arguments (x-max-priority, x-queue-mode). k8s runs a 3-node RabbitMQ cluster (peer discovery k8s, Erlang cookie RABBITMQ_ERLANG_COOKIE in smarttrip-secrets, PDB, preStop await_online_quorum_plus_one); compose runs one node. RabbitMqConfigTest and amqp-connection.service.spec.ts pin the queue arguments.
	• Producer and consumer must declare queues with identical arguments (otherwise PRECONDITION_FAILED). Names live in config (application.yml smarttrip.messaging.*, ai-service app-config.ts), never hard-coded in logic.
	• Contracts evolve additively only: new fields optional/nullable on the consumer (zod .nullish()). A breaking change needs a new event type or routing key, not an in-place edit.
	• The Java record and the zod schema are the two halves of one contract: change both in the same commit.
• Reliability:
	• booking-service never publishes from business code: events go through the Transactional Outbox. Insert the row with OutboxWriter.append (propagation MANDATORY) in the same @Transactional as the state change. OutboxRelay (polling, @Scheduled via OutboxScheduler; no CDC) claims due rows with SELECT … FOR UPDATE SKIP LOCKED, publishes them with the contract headers, publisher confirms and mandatory=true, then sets published_at only after an ack with no return. Nack, return or confirm timeout means attempts++, last_error, and exponential backoff (never given up). Old published rows are purged. Settings are under smarttrip.outbox.* (OUTBOX_* env vars). The backlog is shown in /actuator/health (components.outbox). Delivery is at-least-once with a stable eventId.
	• Consumers are idempotent: state-based guards (e.g. UPDATE ... WHERE ai_briefing IS NULL) or eventId de-duplication. Redelivery must never double-apply a side effect.
	• Manual ack after successful processing; malformed / schema-invalid / permanently failing messages -> nack(requeue=false) -> DLQ. Never requeue=true (poison-message loops).
	• Transient failures retry in-process with exponential backoff (withRetry / fetchWithRetry, 3 attempts) before dead-lettering.
	• Every outbound HTTP/LLM call has a timeout. LLM failures degrade to FallbackMockProvider rather than breaking user flows.
	• Circuit breakers (ai-service, opossum wrapped by DependencyBreaker in src/common/circuit-breaker.ts, held by CircuitBreakerRegistry): one per dependency (gemini, booking-service), and retries (fetchWithRetry, AI SDK maxRetries) run INSIDE the breaker. Only timeouts, network errors, 429 and 5xx count as failures. Other 4xx and content errors do not. OPEN means the call fails fast with CircuitOpenError and the dependency is not touched. The Gemini breaker lives inside GeminiProvider, so business code depends only on LLMProviderStrategy. When it is OPEN: streamChat answers from FallbackMockProvider, generateStructured returns request.fallback(), generateText rejects (the briefing worker skips its retries and dead-letters with requeue=false), and embed rejects with 503 and never returns mock vectors, which would corrupt RAG. When the booking-service breaker (BookingClientService) is OPEN: chat tools return { error, temporarilyUnavailable: true } and itinerary returns 503. UpstreamErrorFilter maps CircuitOpenError to 503 { statusCode, message } + Retry-After. Thresholds come from GEMINI_BREAKER_*, BOOKING_BREAKER_* and BREAKER_ROLLING_WINDOW_MS (app-config.ts). /api/ai/health lists circuitBreakers, and a non-CLOSED breaker makes status "degraded" (still HTTP 200, never DOWN). A new outbound dependency gets its own breaker.
	• Consumers connect in the background with backoff and auto-reconnect; the HTTP API must start even if RabbitMQ is down.
• API design:
	• DTOs at every boundary (no JPA entities in controllers). Validate input (Bean Validation in Java, zod in ai-service).
	• Errors use RFC 7807 ProblemDetail in booking-service and a consistent { statusCode, message } shape in ai-service. Never leak stack traces.
	• Money is DECIMAL / BigDecimal (never float/double), always in TND.
• Observability:
	• Log eventId and bookingRef on every publish/consume line. Propagate X-Request-Id from the gateway through services and into AMQP headers when present (booking-service stores it in outbox_events.headers, because the relay runs off the request thread).
	• Every service exposes a health endpoint used by docker-compose healthchecks; health reports dependency status (DB, RabbitMQ).
	• Request id: the gateway keeps a safe X-Request-Id ([A-Za-z0-9._:-]{1,128}) or generates one. booking-service keeps it in the MDC (RequestIdFilter, RequestId.scope in AMQP listeners; printed by logging.pattern.correlation). ai-service keeps it in AsyncLocalStorage (src/common/request-context.ts, runWithRequestId in consumers; RequestAwareLogger prints it). Outbound HTTP calls forward it. New consumers run inside the message's x-request-id. Unsafe ids are dropped, never logged.
	• Metrics (Prometheus): booking-service /actuator/prometheus (Micrometer), ai-service /metrics (prom-client MetricsService, outside the /api/ai prefix). Neither is routed by the gateway or the ingress. Shared names across services (http_server_requests_seconds, smarttrip_events_consumed_total{event, outcome=processed|duplicate|malformed|failed}); domain metrics are smarttrip_*. Labels are bounded: route templates and fixed enums, never ids, URLs or user text. A new consumer counts its outcomes; a new outbound dependency gets http_client_requests_seconds and a breaker. Dashboard and alert rules live in /observability (compose profile "observability").
	• Tracing (OpenTelemetry -> OTLP/HTTP -> Tempo): booking-service uses Micrometer Tracing + OTel bridge (spring-boot-starter-opentelemetry; observability/OutboxTracing, Spans, TracingConfig); ai-service uses the OTel Node SDK loaded with node --import ./dist/instrumentation.js (src/tracing/*, keep the --import in start scripts and the Dockerfile). W3C traceparent only (no baggage) over HTTP and AMQP headers; OutboxWriter stores the traceparent in outbox_events.headers and the relay opens one PRODUCER span per attempt as its child. The gateway drops client traceparent/tracestate/baggage. Logs print [req=… trace=…] (JSON: traceId). A new consumer extracts the context from the message headers (CONSUMER span, smarttrip.outcome); a new publisher injects it (PRODUCER span); a new outbound dependency gets a CLIENT span. Span names and attributes are templates, ids and enums only: never prompts, model output, chat/user text, tool args/results, SQL values, query strings or exception messages (use Spans.markError / markError with a bounded error.type). Both exporters are wrapped by a redacting exporter (RedactingSpanExporter, src/tracing/redaction.ts) as a backstop; keep their rules identical and keep AI SDK experimental_telemetry off. Tracing must never be required: no endpoint = nothing exported, bounded export timeouts, the services start without Tempo. Settings: TRACING_ENABLED, TRACING_EXPORT_ENABLED, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, TRACING_SAMPLE_RATIO (OTEL_LOG_LEVEL for Node). Tests: InMemorySpanExporter (TestTracing in Java, src/testing/tracing.ts in Node) asserting propagation and that marker user text never appears in spans.
• Configuration:
	• 12-factor: all config via environment variables with sane local defaults. No secrets in the repo; keep .env.example in sync when adding a variable.
• Testing:
	• booking-service: unit tests for services, Testcontainers ITs for the full flow (DB + RabbitMQ). ai-service: unit tests (node:test, npm test; *.spec.ts compiled to dist-test, excluded from the build) for consumers/handlers with mocked LLM, broker and pool.
	• A new event is not done until a test covers: happy path, duplicate delivery (idempotent), and invalid payload (dead-lettered).
• Security (OWASP Top 10 & LLM Top 10; documented in README "Security Architecture"):
	• Gateway: every location includes security-headers.conf (nginx drops inherited add_header once a location sets its own). Keep gateway/security-headers.conf and frontend/security-headers.conf identical. Routes that spend Gemini quota get a limit_req zone (ai_llm 15r/m: chat + itinerary; ai_upload 3r/m); mirror limits in k8s/ingress.yaml. Default body 1m; only the upload route allows 6m. Service, DB and broker host ports bind to 127.0.0.1; only the gateway is public.
	• No authentication by design: ai-service acts only as DEMO_USER_ID (assertDemoUser -> 403 for any other userId). Tools are read-only, take no userId and are bound server-side; booking/payment always needs the user's click.
	• Request schemas in ai-service are zod .strict() (unknown fields -> 400); there is no client "system" role. Bound every string, array and number. In booking-service put Bean Validation on bodies, @PathVariable and @RequestParam; queries use Criteria API or named parameters only.
	• Prompts: end every system prompt with BOUNDARY_INSTRUCTIONS (src/common/prompt-guard.ts); wrap user free text and retrieved documents with wrapUntrusted(); never put secrets in prompts; never use model output in SQL, shell or URL fetches; recompute prices/budgets server-side; sanitizeLine + length caps on model text before it leaves the service. Every LLM call has maxOutputTokens (LLM_MAX_OUTPUT_TOKENS).
	• Uploads: check %PDF- magic bytes (not mimetype), 5 MB max, sanitizeFilename, sanitizeExtractedText before embedding; UPLOAD_MODE=key gates uploads with X-Upload-Key (constant-time compare).
	• Errors never echo exception/parser messages or stack traces (booking: GlobalExceptionHandler + server.error.*; ai-service: { statusCode, message }, bodyParserErrorHandler).
	• Containers: non-root, read_only + tmpfs, cap_drop ALL, no-new-privileges (compose anchors x-hardened / x-hardened-nginx; k8s securityContext). Scans on demand: npm run audit:security, mvn -Psecurity verify.
• Procedures: use the add-domain-event skill (.claude/skills/add-domain-event) when adding a new event type end to end.
