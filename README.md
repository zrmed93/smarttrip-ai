# SmartTrip AI — Event-Driven Travel & Expense Concierge

> A polyglot microservices platform where an AI concierge plans business trips that comply with company policy, books hotels against a corporate wallet, and writes each traveller a personal briefing in the background.

![SmartTrip AI Demo](./docs/demo.gif)

**Angular 22** · **NestJS + Vercel AI SDK (Gemini)** · **Spring Boot 4 (Java 21)** · **RabbitMQ** · **PostgreSQL 16 + pgvector** · **Nginx API Gateway** · **Docker Compose / Kubernetes**

---

## What it does

| | |
|---|---|
| **Policy-aware RAG** | Upload a corporate travel policy PDF. ai-service splits it into chunks, embeds them with Gemini and stores the vectors in pgvector. The chat agent cites the policy when it answers. |
| **Tool-calling agent** | The chat streams token by token and calls three tools: `searchTravelPolicy`, `searchHotels` and `getWalletBalance`. The last two are live REST calls to the core service, made with retries. |
| **Typed itineraries** | "Generate Official Itinerary" returns a Zod-validated JSON plan with the hotel, total cost in TND, whether it fits the budget, any **policy violation**, and a day-by-day schedule. |
| **Transactional booking** | "Confirm & Pay" debits the wallet with a row-level lock in one ACID transaction, then publishes `booking.confirmed`. |
| **Async AI briefing** | A worker consumes the event, generates a packing list and local tips, and publishes `booking.briefed`. The trip card then shows an **AI Briefing** badge. |

---

## System architecture

```
                           ┌───────────────────────────────────────┐
                           │       Browser · Angular 22 SPA        │
                           │   Signals · Zoneless · Tailwind CSS   │
                           └───────────────────┬───────────────────┘
                                               │  HTTP + SSE   http://localhost
                           ┌───────────────────▼───────────────────┐
                           │        Nginx API Gateway  :80         │
                           │  routing · X-Request-Id propagation   │
                           │   proxy_buffering off on /api/ai/*    │
                           └───────────────────┬───────────────────┘
              ┌────────────────────────────────┼────────────────────────────────┐
              │ /                              │ /api/ai/*                      │ /api/core/*
┌─────────────▼─────────────┐    ┌─────────────▼─────────────┐    ┌─────────────▼─────────────┐
│ frontend  (nginx :80)     │    │ ai-service · NestJS :3000 │    │ booking-service :8080     │
│ Angular static build      │    │ RAG over policy PDFs      │    │ Spring Boot 4 · JPA       │
│                           │    │ streaming chat + 3 tools  │───►│ hotels·wallets·bookings   │
│                           │    │ itinerary (Zod schema)    │REST│ ACID wallet debit         │
│                           │    │ booking.confirmed worker  │    │ outbox + polling relay    │
│                           │    │ LLM: Gemini | Mock        │    │ booking.briefed consumer  │
└───────────────────────────┘    └───────┬───────────┬───────┘    └───────┬───────────┬───────┘
                                         │           ▲                    │           ▲
                                     pub │           │ sub            pub │           │ sub
                                 ┌───────▼───────────┴────────────────────▼───────────┴───────┐
                                 │ RabbitMQ · exchange smarttrip.events (topic)               │
                                 │ booking.confirmed → q smarttrip.booking.confirmed          │
                                 │ booking.briefed   → q smarttrip.booking.briefed            │
                                 │ nack(requeue=false) → smarttrip.dlx → smarttrip.dlq        │
                                 └────────────────────────────────────────────────────────────┘

                                 Database-per-service · PostgreSQL 16 + pgvector
                                 ┌───────────────────────────┐    ┌───────────────────────────┐
                                 │ ai_db ◄─ ai-service       │    │ booking_db ◄─ booking-svc │
                                 │ role: ai_user             │    │ role: booking_user        │
                                 │ document_chunks (768-d)   │    │ hotels · user_wallets     │
                                 │   + HNSW cosine index     │    │ bookings (+ ai_briefing)  │
                                 │ processed_events (inbox)  │    │ outbox_events             │
                                 └───────────────────────────┘    └───────────────────────────┘
                                 One server, two databases; CONNECT revoked from PUBLIC,
                                 so neither role can reach the other service's data.
                                 (VECTOR_STORE=qdrant moves the vectors to Qdrant.)
```

**Data ownership.** Each service has its own database and its own role, and neither role can connect to the other database. ai-service never reads or writes `booking_db`:

- It gets booking data from the event payload and from REST tools.
- It returns the generated briefing as an event, which booking-service writes to its own table.

### Booking → briefing flow (choreography, no orchestrator)

```
 Angular        booking-service                    RabbitMQ                      ai-service
    │ POST /api/core/bookings │                         │                              │
    │────────────────────────►│ BEGIN                   │                              │
    │                         │  SELECT wallet FOR UPDATE                              │
    │                         │  debit, INSERT booking  │                              │
    │                         │  INSERT outbox_events   │  (same transaction)          │
    │                         │ COMMIT                  │                              │
    │◄─── 201 + new balance ──│                         │                              │
    │                         │ outbox relay (1s poll): │                              │
    │                         │  SELECT … FOR UPDATE    │                              │
    │                         │    SKIP LOCKED          │                              │
    │                         │── publish ─────────────►│ booking.confirmed            │
    │                         │◄─ confirm ──────────────│─────────────────────────────►│ eventId in processed_events? ─► ack (dup)
    │                         │  SET published_at       │                              │ Gemini briefing (3x backoff)
    │                         │                         │◄──── booking.briefed ────────│ publish (confirms) → record eventId → ack
    │                         │◄────────────────────────│                              │
    │                         │ UPDATE bookings SET ai_briefing=…                      │
    │                         │   WHERE booking_ref=… AND ai_briefing IS NULL  (idempotent)
    │ GET /api/core/bookings/1 (poll) → aiBriefingReady: true → "AI Briefing" badge     │
```

Any message that is malformed, fails schema validation, or keeps failing after in-process retries is rejected with `requeue=false` and lands in **`smarttrip.dlq`**. Nothing is ever requeued in a loop.

### Circuit breakers (ai-service)

```
 CLOSED --(> ERROR_PERCENT of calls failed, after VOLUME_THRESHOLD calls in the window)--> OPEN
 OPEN   --(RESET_TIMEOUT_MS)--> HALF_OPEN --trial succeeds--> CLOSED
                                         --trial fails-----> OPEN
```

While a breaker is OPEN, calls are rejected at once (`CircuitOpenError`) without touching the dependency, and each feature degrades:

| Dependency | Operation | While OPEN |
|---|---|---|
| Gemini (breaker inside `GeminiProvider`) | chat (`streamChat`) | Offline answer from `FallbackMockProvider`, built from the real tools |
| | itinerary (`generateStructured`) | Deterministic fallback itinerary computed from real hotels, wallet and policy |
| | briefing worker (`generateText`) | Rejects with no retries. The message is dead-lettered (`requeue=false`), as for any failure |
| | embeddings (`embed`) | **503** `{ statusCode, message }` + `Retry-After`. Never mock vectors, because they would corrupt the RAG store. Policy search inside chat or itinerary is skipped. |
| booking-service (`BookingClientService`) | chat tools | `{ error: "booking-service is temporarily unavailable…", temporarilyUnavailable: true }` |
| | `POST /api/ai/itinerary` | **503** `{ statusCode, message }` + `Retry-After` |

State changes are logged (`[CircuitBreaker:gemini] state -> OPEN …`). `GET /api/ai/health` lists `circuitBreakers` (state, rolling-window counts, `retryAfterMs`). Any breaker that is not CLOSED turns `status` into `"degraded"`. The endpoint still returns HTTP 200, so the container is not restarted while it keeps serving.

**If RabbitMQ is down** when a booking is made, the booking still succeeds (201, wallet debited). `booking.confirmed` waits in `booking_db.outbox_events`. The relay retries with exponential backoff (1 s doubling up to 5 min, recording `attempts` and `last_error`) and delivers the event once the broker is back. A row is marked published only after the broker's publisher confirm. A nack, an unroutable return (`mandatory=true`) or a confirm timeout counts as a failed attempt. Delivery is at-least-once with a stable `eventId`, so the idempotent consumer absorbs any re-send. The backlog (`pending`, `oldestPendingAgeSeconds`) is shown in `GET :8080/actuator/health` under `components.outbox`.

---

## Design patterns & system design decisions

| Pattern / decision | Where | Why it matters |
|---|---|---|
| **Database-per-Service** | `booking_db` (booking-service) and `ai_db` (ai-service), each with its own role. `CONNECT` is revoked from `PUBLIC` ([db/00-create-databases.sh](db/00-create-databases.sh)). | No shared tables and no cross-service joins. The schemas can change and scale independently. The only way into another service's data is its API or its events. |
| **Strategy — LLM provider** | `LLMProviderStrategy` → `GeminiProvider` / `FallbackMockProvider`, injected via a NestJS DI token ([ai-service/src/llm](ai-service/src/llm)). | The backend is swappable without touching business logic. The app keeps working without an API key, and an LLM outage degrades to the mock instead of an error page. |
| **Strategy — vector store** | `VectorStore` → `PgVectorStore` / `QdrantVectorStore`, selected by `VECTOR_STORE` ([ai-service/src/vector-store](ai-service/src/vector-store)). | Polyglot persistence on demand. pgvector replaces a document atomically in one transaction; Qdrant uses deterministic point ids. |
| **Event-Driven Choreography** | `booking.confirmed` (Java → Node) and `booking.briefed` (Node → Java) on topic exchange `smarttrip.events`. | Services stay decoupled in time and in code. A booking succeeds even when the AI or the LLM is down, and the briefing arrives later. |
| **Idempotent consumers** | ai-service: `ai_db.processed_events` (eventId inbox). booking-service: `UPDATE … WHERE ai_briefing IS NULL`. | At-least-once delivery becomes effectively-once processing. A redelivery never calls the LLM twice and never overwrites a briefing. |
| **Dead Letter Queue** | `x-dead-letter-exchange = smarttrip.dlx` → `smarttrip.dlq`, with manual acks and `requeue=false` on permanent failure. | Poison messages are isolated for inspection instead of blocking the queue or looping forever. |
| **Transactional Outbox** | `booking.confirmed` is inserted into `outbox_events` in the same `@Transactional` as the wallet debit and the booking ([OutboxWriter](booking-service/src/main/java/com/smarttrip/booking/messaging/OutboxWriter.java)). A polling relay ([OutboxRelay](booking-service/src/main/java/com/smarttrip/booking/messaging/OutboxRelay.java)) claims rows with `FOR UPDATE SKIP LOCKED`, publishes with confirms and `mandatory=true`, then sets `published_at`. Failures back off exponentially, and a cleanup job deletes old published rows. | No dual write: an event exists if and only if its booking committed. It survives a RabbitMQ outage or a crash right after commit. Replicas share the relay without coordination. |
| **Retry with Exponential Backoff** | `withRetry` / `fetchWithRetry` (3 attempts, jitter, per-attempt timeout, 4xx fail fast) in [ai-service/src/common/retry.ts](ai-service/src/common/retry.ts). The Java consumer retries DB errors the same way. | Transient network, LLM and DB failures heal in-process. Permanent ones fail fast and go to the DLQ. |
| **API Gateway** | Nginx ([gateway/nginx.conf](gateway/nginx.conf)) in Compose; ingress-nginx ([k8s/ingress.yaml](k8s/ingress.yaml)) in Kubernetes. | One origin, so no CORS in production. Routing is centralised, `X-Request-Id` is propagated, and streaming is handled at the edge (`proxy_buffering off`). |
| **Repository + DTO** | JPA entities (`Hotel`, `UserWallet`, `Booking`) never leave the service layer. Java records serve as request/response DTOs, with Bean Validation and RFC 7807 `ProblemDetail` errors. | The public API stays stable while the persistence model evolves. Inputs are validated at the boundary. |
| **Contract-first events** | Java `record` ⇄ Zod schema, changed in the same commit. New fields are additive and `.nullish()` on the consumer. | Producer and consumer can be deployed independently without breaking each other. |
| **Circuit Breaker** | One breaker per dependency (`gemini`, `booking-service`): opossum, wrapped by `DependencyBreaker` in [ai-service/src/common/circuit-breaker.ts](ai-service/src/common/circuit-breaker.ts). Retries run *inside* the breaker. Timeouts, network errors, 429 and 5xx count as failures. Other 4xx do not. | During an ongoing outage, requests fail fast or degrade instead of each one paying timeouts plus 3 retries. See *Circuit breakers* below. |
| **Resilient startup** | The AMQP connection runs in the background with backoff and auto-reconnect. Healthchecks report DB, vector store and broker status. | The HTTP API starts even if RabbitMQ is down. `depends_on: service_healthy` orders startup. |

> 📚 Study guide covering every pattern above, the patterns not used yet (Outbox, Circuit Breaker, Saga, CQRS, Event Sourcing), a microservices glossary and a roadmap: **[docs/MICROSERVICES-PATTERNS.md](docs/MICROSERVICES-PATTERNS.md)**

---

## Quick start

> 📘 Full step-by-step guide (Docker, local dev with hot reload, troubleshooting): **[docs/RUNNING.md](docs/RUNNING.md)**

**Prerequisites:** Docker Desktop (or Docker Engine + Compose v2). A free [Gemini API key](https://aistudio.google.com/apikey) is optional: without one, the app runs in offline demo mode with the mock LLM.

```bash
git clone <this-repo> smarttrip-ai && cd smarttrip-ai

cp .env.example .env          # optional: set GEMINI_API_KEY=... in .env
docker compose up --build     # first build takes a few minutes (Maven + Angular)
```

When all containers report `healthy` (`docker compose ps`), open:

| URL | What |
|---|---|
| **http://localhost** | The app, through the API gateway |
| http://localhost/api/core/swagger-ui.html | booking-service OpenAPI / Swagger UI |
| http://localhost/api/ai/health | ai-service health: LLM provider, DB, vector store, RabbitMQ, circuit breakers (`status: degraded` while one is open) |
| http://localhost:8080/actuator/health | booking-service health: DB, RabbitMQ, outbox backlog (`pending`, `oldestPendingAgeSeconds`) |
| http://localhost:15672 | RabbitMQ management (`smarttrip` / `smarttrip`, or your `.env` values) |

> **Port 80 already in use** (IIS, Skype, another web server)? Set `GATEWAY_PORT=8000` in `.env` and open http://localhost:8000.
>
> **Upgrading from an older checkout?** The databases are created on the first start of an empty volume. Run `docker compose down -v` once to recreate them as `booking_db` / `ai_db`. The `outbox_events` table does not need this: booking-service creates it at startup with idempotent DDL ([outbox-schema.sql](booking-service/src/main/resources/db/outbox-schema.sql)) if an existing `booking_db` lacks it.

Optional Qdrant vector store: `VECTOR_STORE=qdrant docker compose --profile qdrant up --build`.

---

## Try it: end-to-end demo with the sample policy

[sample-docs/Corporate_Travel_Policy_2026.pdf](sample-docs/Corporate_Travel_Policy_2026.pdf) is a realistic policy. Its key rules:

| Rule | Limit |
|---|---|
| Nightly cap | Tunis 280 TND · Hammamet/Sousse 240 TND · Djerba 260 TND |
| Star rating | 3★ and 4★ only. 5★ needs CTO / VP Operations approval. |
| Cancellation | Free cancellation is mandatory |
| Trip length | At most 4 consecutive nights |
| Meals | 65 TND per day |

The seeded demo user is **Ahmed Ben Ali**, wallet **1,500.00 TND**.

1. **Upload the policy.** In the left column, use *PDF Policy Uploader* and pick `sample-docs/Corporate_Travel_Policy_2026.pdf`, or:
   ```bash
   curl -F "file=@sample-docs/Corporate_Travel_Policy_2026.pdf" http://localhost/api/ai/documents/upload
   ```
2. **Ask the agent** in the chat. You'll see tool calls stream in:
   - *"What's the maximum nightly rate in Hammamet, and are 5-star hotels allowed?"* calls `searchTravelPolicy` and answers 240 TND, with 5★ only with approval.
   - *"Find me a hotel in Hammamet under 200 TND for 3 nights. Can I afford it?"* calls `searchHotels` and `getWalletBalance`.
3. **Test the guardrails.** Ask for *"3 nights at Yasmine Beach Resort in Hammamet"*, then click **Generate Official Itinerary**. The card shows `withinBudget` and a `policyViolationReason`: 5★, and 395 TND is over the 240 TND cap. Try *Sousse Pearl Marina* (no free cancellation) or a 5-night trip too.
4. **Book a compliant trip.** Ask for *"3 nights at Les Orangers Garden Hotel in Hammamet"* (3★, 160 TND, free cancellation), generate the itinerary, then click **Confirm & Pay with Wallet**. The wallet card drops to **1,020.00 TND** immediately.
5. **Watch the event flow.** Within a few seconds the trip in *My Trips* gets an **AI Briefing** badge with a packing list, local tips and phrases. In RabbitMQ management, look at `smarttrip.booking.confirmed`, `smarttrip.booking.briefed` and `smarttrip.dlq`. Follow it in the logs:
   ```bash
   docker compose logs -f booking-service ai-service | grep -E "eventId|bookingRef"
   ```

Streaming check from the terminal (tokens arrive progressively through the gateway):
```bash
curl -N http://localhost/api/ai/chat -H "Content-Type: application/json" \
  -d '{"messages":[{"id":"1","role":"user","parts":[{"type":"text","text":"What is the meal allowance?"}]}]}'
```

---

## API

All routes go through the gateway (`http://localhost`).

| Method | Path | Service | Description |
|---|---|---|---|
| `GET` | `/api/core/hotels?city=&maxPrice=` | booking | Search the hotel catalogue |
| `GET` | `/api/core/wallets/{userId}` | booking | Wallet balance (TND) |
| `POST` | `/api/core/bookings` | booking | `{userId, hotelId, nights}`: checks balance, debits, saves, publishes `booking.confirmed` |
| `GET` | `/api/core/bookings/{userId}` | booking | Trips, including the async `aiBriefing` |
| `POST` | `/api/ai/documents/upload` | ai | Multipart PDF: parse, chunk (500/50), embed, store. Re-uploading replaces the document's chunks. |
| `GET` | `/api/ai/documents` | ai | Indexed documents and chunk counts |
| `POST` | `/api/ai/chat` | ai | Streaming chat (AI SDK UI message stream) with 3 tools |
| `POST` | `/api/ai/itinerary` | ai | `generateObject` + Zod: typed itinerary with budget and policy check |
| `GET` | `/api/ai/health` · `/actuator/health` | both | Liveness, plus DB / broker / vector store status, and booking-service's outbox backlog |

### Event contracts (`smarttrip.events`, topic)

| Routing key | Producer → consumer | Queue (→ DLQ) | Payload | Idempotency guard |
|---|---|---|---|---|
| `booking.confirmed` | booking-service → ai-service | `smarttrip.booking.confirmed` (`booking.confirmed.dead`) | `eventId, bookingRef, hotelName, city, nights, stars?, freeCancellation?, totalCost?, travellerName?, confirmedAt?` | `ai_db.processed_events` (eventId) |
| `booking.briefed` | ai-service → booking-service | `smarttrip.booking.briefed` (`booking.briefed.dead`) | `eventId, bookingRef, briefing, sourceEventId?` | `WHERE ai_briefing IS NULL` |

Every message has `message-id = eventId`, an `eventType` header, persistent delivery mode, `application/json` content, no `__TypeId__`, and `x-request-id` when there is one. booking-service's events go through the outbox: the JSON payload and `x-request-id` are stored with the row when the booking commits, and the relay sends them unchanged.

---

## Configuration

All configuration comes from environment variables (12-factor), with working defaults. See [.env.example](.env.example).

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | *(empty → mock LLM)* | Google Gemini key for chat, tools, JSON and embeddings |
| `LLM_PROVIDER` | `gemini` | `gemini` \| `mock` |
| `GEMINI_CHAT_MODEL` / `GEMINI_EMBEDDING_MODEL` | `gemini-3.5-flash` / `gemini-embedding-001` | Models (embeddings truncated to 768 dims) |
| `GEMINI_THINKING_LEVEL` | `low` | Gemini 3.x reasoning depth (`default` \| `minimal` \| `low` \| `medium` \| `high`); higher is slower |
| `LLM_TIMEOUT_MS` / `LLM_MAX_RETRIES` | `30000` / `1` | Per LLM call (per chat step) timeout; AI SDK retries on 429/5xx |
| `BREAKER_ROLLING_WINDOW_MS` | `60000` | Rolling window over which breaker error rates are computed |
| `GEMINI_BREAKER_VOLUME_THRESHOLD` / `_ERROR_PERCENT` / `_RESET_TIMEOUT_MS` | `5` / `50` / `30000` | Gemini breaker: minimum calls before it may open, failure % that opens it, OPEN cooldown before a HALF_OPEN trial |
| `BOOKING_BREAKER_VOLUME_THRESHOLD` / `_ERROR_PERCENT` / `_RESET_TIMEOUT_MS` | `5` / `50` / `15000` | booking-service breaker, same meaning |
| `VECTOR_STORE` | `pgvector` | `pgvector` (ai_db) \| `qdrant` |
| `BOOKING_DB_USER` / `BOOKING_DB_PASSWORD` | `booking_user` / `booking_pass` | booking-service credentials (booking_db only) |
| `AI_DB_USER` / `AI_DB_PASSWORD` | `ai_user` / `ai_pass` | ai-service credentials (ai_db only) |
| `POSTGRES_ADMIN_USER` / `POSTGRES_ADMIN_PASSWORD` | `postgres` / `postgres` | Superuser, used only by the init script |
| `RABBITMQ_USER` / `RABBITMQ_PASSWORD` | `smarttrip` / `smarttrip` | Broker credentials |
| `GATEWAY_PORT` | `80` | Host port of the gateway |
| `OUTBOX_POLL_INTERVAL` / `OUTBOX_BATCH_SIZE` | `1s` / `50` | Outbox relay: pause between runs, rows claimed per transaction |
| `OUTBOX_CONFIRM_TIMEOUT` | `5s` | Wait for publisher confirms before counting a failed attempt |
| `OUTBOX_INITIAL_BACKOFF` / `OUTBOX_MAX_BACKOFF` | `1s` / `5m` | Retry delay, doubled per failed attempt, capped (rows are never given up on) |
| `OUTBOX_RETENTION` / `OUTBOX_CLEANUP_INTERVAL` | `7d` / `1h` | Published rows older than the retention are deleted |

---

## Tests & quality gates

```bash
# booking-service: unit tests + Testcontainers ITs (real Postgres + RabbitMQ; needs Docker)
cd booking-service && ./mvnw clean verify          # Windows: mvnw.cmd clean verify

# ai-service: typecheck/build + node:test unit tests (mocked LLM, broker and DB)
cd ai-service && npm ci && npm run build && npm test

# frontend: production build + Vitest
cd frontend && npm ci && npm run build && npx ng test --watch=false
```

Every event is covered for the **happy path**, **duplicate delivery** (idempotent, no second side effect) and **invalid payload** (dead-lettered).
- `BookingFlowIT` drives real HTTP → Postgres → RabbitMQ, including `booking.briefed` stored exactly once and the DLQ routing. It also covers the outbox. A booking made while RabbitMQ is stopped returns 201 and leaves a pending row; when the broker restarts, the event is delivered with the right headers and the row is marked published. A transaction that fails after the outbox insert leaves no row.
- `OutboxRelayTest` covers each publisher-confirm outcome (ack, nack, timeout, unroutable return, broker unreachable) and the backoff. `OutboxSchemaDriftTest` keeps `db/init.sql` and the startup DDL identical.
- `booking-confirmed.consumer.spec.ts` covers the ai-service side.

---

## Kubernetes (bonus)

Production-style manifests live in [k8s/](k8s). They include StatefulSets with PVCs for Postgres and RabbitMQ, and Deployments with startup, readiness and liveness probes, resource requests and limits, rolling updates, PodDisruptionBudgets, an HPA for ai-service, and a non-root, read-only root filesystem where the image allows it. ingress-nginx replaces the Compose gateway, with buffering disabled on the AI routes for streaming.

```bash
# 1. Build images and make them visible to your cluster (kind shown; minikube: `minikube image load`)
docker build -t smarttrip/booking-service:1.0.0 booking-service
docker build -t smarttrip/ai-service:1.0.0      ai-service
docker build -t smarttrip/frontend:1.0.0        frontend
kind load docker-image smarttrip/booking-service:1.0.0 smarttrip/ai-service:1.0.0 smarttrip/frontend:1.0.0

# 2. Configure secrets (git-ignored copy)
cp k8s/configmap-secret.example.yaml k8s/configmap-secret.yaml   # set GEMINI_API_KEY, passwords

# 3. Deploy (the flag lets kustomize reuse /db as the Postgres bootstrap ConfigMap)
kubectl kustomize --load-restrictor LoadRestrictionsNone k8s | kubectl apply -f -
kubectl -n smarttrip get pods -w

# 4. Browse: requires ingress-nginx; add "127.0.0.1 smarttrip.local" to your hosts file
open http://smarttrip.local
```

| File | Contents |
|---|---|
| `namespace.yaml`, `kustomization.yaml` | `smarttrip` namespace; one-command apply; `postgres-init` ConfigMap generated from `/db` |
| `configmap-secret.example.yaml` | `smarttrip-config` (non-secret settings) and `smarttrip-secrets` (API key, DB and broker passwords) |
| `postgres.yaml` | pgvector StatefulSet + headless Service. Creates `booking_db` and `ai_db` on first start. |
| `rabbitmq.yaml` | Broker StatefulSet + Service (AMQP and management) |
| `booking-service.yaml` | Deployment (2 replicas, Actuator probes) + Service + PDB |
| `ai-service.yaml` | Deployment (competing consumers) + Service + HPA + PDB |
| `frontend.yaml` | Deployment + Service |
| `ingress.yaml` | `/api/ai` (streaming annotations), `/api/core`, `/` |

---

## Project structure

```
smarttrip-ai/
├── frontend/          Angular 22 — standalone components, Signals, zoneless, Tailwind CSS
├── ai-service/        NestJS — AiModule (chat, itinerary), DocumentsModule (RAG), RabbitMqModule
│   └── src/{llm,vector-store,rabbitmq,booking-client,common,config}
├── booking-service/   Spring Boot 4 (Java 21) — controller / service / repository / entity / dto / event / messaging
├── gateway/           nginx.conf — API Gateway
├── db/                00-create-databases.sh (booking_db + ai_db, roles), init.sql (booking schema + seed)
├── k8s/               Kubernetes manifests (kustomize)
├── sample-docs/       Corporate_Travel_Policy_2026.pdf
└── docker-compose.yml
```

---

## Trade-offs & next steps

- **Outbox: polling, at-least-once.** The relay polls every second, so `booking.confirmed` can take up to about a second longer than a direct publish. It holds its row locks while it waits for confirms (`OUTBOX_CONFIRM_TIMEOUT`). A confirm lost after the broker stored the message means a re-send with the same `eventId`, which consumers de-duplicate. Ordering is per row, not global (a retried row can overtake), which is fine for one event per booking. CDC (Debezium on the WAL) would remove the polling but needs Kafka Connect, which is out of scope here.
- **One Postgres server, two databases.** The services are isolated at the database and role level, which is enough to enforce ownership. In production each database would get its own instance.
- **No authentication, by design.** A demo user (`userId = 1`) is pre-seeded. A real deployment would put OIDC at the gateway and propagate the user identity in a JWT.
- **Observability.** `X-Request-Id` is propagated from the gateway through the services and into AMQP headers, and every event log line carries `eventId` and `bookingRef`. The next steps are OpenTelemetry traces and RED metrics.
