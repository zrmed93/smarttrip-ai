# Microservices Patterns: a SmartTrip AI study guide

This guide explains the microservices design patterns behind SmartTrip AI. For each pattern it says what problem it solves, how it fits this project (or why it doesn't yet), and where to find it in the code. It ends with a glossary, a roadmap and some interview-style questions.

> **The project in one sentence:** booking-service (Spring Boot) and ai-service (NestJS) each own their own database. They talk **synchronously** over REST through an API gateway, and **asynchronously** through RabbitMQ events (`booking.confirmed` → `booking.briefed`).

---

## Contents

1. [The big picture](#1-the-big-picture)
2. [Patterns used in this project](#2-patterns-used-in-this-project)
3. [Patterns not used (yet)](#3-patterns-not-used-yet)
4. [Glossary of microservices terms](#4-glossary-of-microservices-terms)
5. [Roadmap](#5-roadmap)
6. [Interview cheat sheet](#6-interview-cheat-sheet)

---

## 1. The big picture

```
                         ┌───────────────────────────────┐
  Browser (Angular) ───► │ API Gateway (Nginx / Ingress) │
                         └───────┬───────────────┬───────┘
                   /api/core/*   │               │   /api/ai/*
                                 ▼               ▼
                  ┌──────────────────┐  REST   ┌──────────────────┐
                  │ booking-service  │◄────────│ ai-service       │
                  │ (Java, Spring)   │ (tools) │ (Node, NestJS)   │
                  └───┬──────────▲───┘         └───▲──────────┬───┘
                      │          │                 │          │
          booking.confirmed   booking.briefed      │          │
                      ▼          │                 │          ▼
                  ┌──────────────┴─────────────────┴───┐   Gemini API
                  │ RabbitMQ: topic exchange           │
                  │ smarttrip.events (+ DLX / DLQ)     │
                  └────────────────────────────────────┘
                      │                                       │
                  booking_db                              ai_db (+ Qdrant)
           (hotels, wallets, bookings)          (processed_events, vector chunks)
```

| Communication | When | Examples |
|---|---|---|
| **Synchronous** (REST) | The caller needs the answer to continue | Confirm & pay, list hotels, the chat tools `searchHotels` / `getWalletBalance` |
| **Asynchronous** (events) | Something happened and others can react later | `booking.confirmed` → AI briefing → `booking.briefed` |

---

## 2. Patterns used in this project

### 2.1 Database per Service

- **What it means:** each service owns its own data, and no other service reads or writes it directly.
- **Problem it solves:** with a shared database, services become coupled through the schema. Changing a column in one service breaks another, and you can't scale or deploy them independently.
- **In SmartTrip:**
  - booking-service owns `booking_db` (hotels, user_wallets, bookings).
  - ai-service owns `ai_db` (processed_events, document_chunks) or the Qdrant collection.
  - Each service has its own database role, and `CONNECT` is revoked from `PUBLIC` ([db/00-create-databases.sh](../db/00-create-databases.sh)).
  - ai-service can't write the briefing into `bookings`, so it **sends it as an event** and booking-service writes it.
- **Trade-off:** no cross-service joins and no cross-service transactions. You share data through APIs and events, and accept eventual consistency.

### 2.2 API Gateway

- **What it means:** one entry point that routes requests to the right service and handles cross-cutting concerns.
- **Problem it solves:** without it, clients need to know every service's address and port, you run into CORS problems, and logging and limits get repeated in every service.
- **In SmartTrip:**
  - Docker Compose uses Nginx: [gateway/nginx.conf](../gateway/nginx.conf). Kubernetes uses ingress-nginx: [k8s/ingress.yaml](../k8s/ingress.yaml).
  - It routes `/api/ai/*` → ai-service, `/api/core/*` → booking-service, and `/` → frontend.
  - It generates or forwards `X-Request-Id`, turns off buffering for the streamed chat, allows 6 MB request bodies on the upload route only (1 MB elsewhere), sets timeouts, adds the security headers (CSP, nosniff, frame denial) and applies per-IP rate limits.
- **Gateway vs load balancer:** a load balancer spreads traffic across **copies of the same** service. A gateway routes requests to **different** services based on the path. Ingress does both: it routes at layer 7 and balances load across pods. See the [glossary](#load-balancer-vs-api-gateway-vs-ingress).

### 2.3 Event-Driven Architecture & Choreography

- **What it means:** services publish events ("X happened") and other services react to them. **Choreography** means there's no central coordinator; each service knows what to do when an event arrives.
- **Problem it solves:** with direct calls, the caller depends on the callee being up and fast. Events decouple services **in time** (the consumer can be down) and **in code** (the producer doesn't know who listens).
- **In SmartTrip:**

  ```
  booking-service ──booking.confirmed──► ai-service   (generates a briefing with Gemini)
  booking-service ◄──booking.briefed──── ai-service   (booking-service stores it)
  ```

  | Event | Publisher | Consumer |
  |---|---|---|
  | `booking.confirmed` | [BookingEventPublisher.java](../booking-service/src/main/java/com/smarttrip/booking/messaging/BookingEventPublisher.java) → outbox → [OutboxRelay.java](../booking-service/src/main/java/com/smarttrip/booking/messaging/OutboxRelay.java) | [booking-confirmed.consumer.ts](../ai-service/src/rabbitmq/booking-confirmed.consumer.ts) |
  | `booking.briefed` | [booking-events.publisher.ts](../ai-service/src/rabbitmq/booking-events.publisher.ts) | [BookingBriefedListener.java](../booking-service/src/main/java/com/smarttrip/booking/messaging/BookingBriefedListener.java) |

- **Rule of thumb:** the service that **owns the fact** publishes the event, and the service that **needs it** consumes it.
- **Trade-off:** the flow is spread across services, so it's harder to see. Logging `eventId`, `bookingRef` and `X-Request-Id` helps trace it.

### 2.4 Publish/Subscribe with a Topic Exchange

- **What it means:** producers publish to an **exchange** with a **routing key**, and each consumer gets its own **queue** bound to the keys it cares about.
- **In SmartTrip:** topic exchange `smarttrip.events`, with routing keys `<aggregate>.<pastTenseVerb>`, and one durable queue per consumer per event (`smarttrip.booking.confirmed`, `smarttrip.booking.briefed`). Topology: [RabbitMqConfig.java](../booking-service/src/main/java/com/smarttrip/booking/config/RabbitMqConfig.java).
- **Why it helps:** a new consumer (say, a notification-service) binds its own queue to `booking.confirmed` and starts receiving events, **without changing the producer**.

### 2.5 Event Contracts (contract-first, additive evolution)

- **What it means:** an event's structure is a public API between services, and it has to evolve without breaking either side.
- **In SmartTrip:** each event is defined twice, as a Java `record` ([event/](../booking-service/src/main/java/com/smarttrip/booking/event/)) and as a zod schema in ai-service. Both are changed in the same commit. New fields are optional (`.nullish()`), and a breaking change gets a new event type or routing key.
- **Headers:** `message-id = eventId`, `eventType`, `x-request-id`, persistent delivery, no Java `__TypeId__` (the consumer is Node.js).

### 2.6 Idempotent Consumer

- **What it means:** processing the same message twice has the same effect as processing it once.
- **Problem it solves:** RabbitMQ delivers **at least once**. A crash before the ack means the message is delivered again.
- **In SmartTrip, two layers:**

  | Layer | Technique | Where |
  |---|---|---|
  | ai-service | **eventId de-duplication**: skip if the `eventId` is already in `ai_db.processed_events` | [briefing.service.ts](../ai-service/src/rabbitmq/briefing.service.ts), [processed-events.store.ts](../ai-service/src/rabbitmq/processed-events.store.ts) |
  | booking-service | **state-based guard**: `UPDATE bookings SET ai_briefing = ? WHERE booking_ref = ? AND ai_briefing IS NULL` | [BookingRepository.java](../booking-service/src/main/java/com/smarttrip/booking/repository/BookingRepository.java) |

- ai-service records the eventId **after** publishing, so a crash leads to processing it again, never to losing it. The state guard on the Java side catches the resulting duplicate `booking.briefed`.
- **Key formula:** *at-least-once delivery + idempotent consumer = effectively-once processing.*

### 2.7 Manual Acknowledgement & Publisher Confirms

- **Consumer ack:** both consumers use **manual ack**. A message is deleted only after successful processing. A crash before the ack means RabbitMQ delivers it again.
- **Publisher confirm:** the broker tells the producer "I've stored it." Combined with `mandatory=true`, a message with no matching queue comes back instead of being silently dropped.
- **Never `requeue=true`:** a message that always fails would loop forever (a poison message). Failures are retried inside the consumer, then dead-lettered.

```
Producer ──publish──► RabbitMQ ──deliver──► Consumer
        ◄──confirm───          ◄────ack─────
```

### 2.8 Dead Letter Queue (DLQ)

- **What it means:** a holding area for messages that can't be processed.
- **Problem it solves:** without it, a bad message is either lost (if acked) or loops forever and blocks the queue (if requeued).
- **In SmartTrip:** each queue has `x-dead-letter-exchange = smarttrip.dlx` and a routing key of `<key>.dead`. Rejected messages land in `smarttrip.dlq`, and RabbitMQ adds an `x-death` header recording why.
- **What gets dead-lettered:** malformed JSON, schema-invalid payloads, an unknown `bookingRef`, and failures that persist after 3 retries.
- **The delivery limit:** the queues are quorum queues with `x-delivery-limit = 10`. A message that keeps coming back because its consumer crashes before acking (so it never gets the chance to nack it) is dead-lettered after 10 deliveries.
- **What a DLQ does *not* fix:** messages that **never reached** the broker. That's the outbox's job ([§3.1](#31-transactional-outbox)).

### 2.9 Retry with Exponential Backoff (bounded retries)

- **What it means:** retry a failed call a few times, waiting longer each time (and with some randomness, called jitter).
- **Problem it solves:** brief failures like a network blip, a restarting service, or a Gemini 503.
- **In SmartTrip:** `withRetry` / `fetchWithRetry` in [retry.ts](../ai-service/src/common/retry.ts): 3 attempts, a timeout per attempt, and 4xx errors fail immediately. The Java consumer retries database errors the same way.
- **Limit:** retries assume the failure is **short**. During a long outage, every request still pays for all the retries. That's where a circuit breaker helps ([§3.2](#32-circuit-breaker)).

### 2.10 Graceful Degradation (Fallback)

- **What it means:** when a dependency fails, return a reduced but useful result instead of an error.
- **In SmartTrip:** no `GEMINI_API_KEY` means `FallbackMockProvider` is used. If a structured Gemini call fails, the itinerary returns a deterministic fallback computed from real hotel data. A booking still succeeds when the AI is down, and the briefing comes later.

### 2.11 Strategy Pattern (with Dependency Injection)

- **What it means:** interchangeable implementations behind one interface. The business code depends only on the interface.
- **Problem it solves:** without it, `if (provider === 'gemini') … else …` would be scattered everywhere, and every new backend would mean editing the business code.
- **In SmartTrip (two strategies):**

  | Interface | Implementations | Selected by |
  |---|---|---|
  | `LLMProviderStrategy` ([llm/](../ai-service/src/llm/)) | `GeminiProvider`, `FallbackMockProvider` | `LLM_PROVIDER` + whether the API key is set, in `llm.module.ts` |
  | `VectorStore` ([vector-store/](../ai-service/src/vector-store/)) | `PgVectorStore`, `QdrantVectorStore` | `VECTOR_STORE=pgvector\|qdrant`, in `vector-store.module.ts` |

- Services inject `@Inject(LLM_PROVIDER)` and `@Inject(VECTOR_STORE)` and never know which concrete class they got.
- **Benefits:** switching backend is a config change, it follows the Open/Closed principle, tests can use the mock, and Qdrant is available as a second database where it fits (polyglot persistence).

### 2.12 Repository + DTO

- **Repository:** hides data access behind a collection-like interface (Spring Data JPA). Each repository adds domain-specific queries:
  - `findByIdForUpdate` with a pessimistic lock ([UserWalletRepository.java](../booking-service/src/main/java/com/smarttrip/booking/repository/UserWalletRepository.java))
  - `join fetch` to avoid N+1 queries, and the idempotent `setAiBriefingIfAbsent` ([BookingRepository.java](../booking-service/src/main/java/com/smarttrip/booking/repository/BookingRepository.java))
  - Optional filters as Specifications ([HotelRepository.java](../booking-service/src/main/java/com/smarttrip/booking/repository/HotelRepository.java))
- **DTO:** plain records define exactly what crosses an API boundary ([dto/](../booking-service/src/main/java/com/smarttrip/booking/dto/)).
  - `BookingRequest` has **no price field**, so the client can't set the cost (this prevents over-posting).
  - `BookingResponse.from(entity)` flattens the hotel fields and adds a computed field, `aiBriefingReady`.
- **Rule:** JPA entities never leave the service layer. Controllers take and return DTOs. In ai-service, zod schemas play the DTO role.

### 2.13 Locking for Concurrency (pessimistic)

- **Problem it solves:** two requests at the same time could both read a 1500 TND balance and both spend 1000 TND.
- **In SmartTrip:** `@Lock(PESSIMISTIC_WRITE)`, which is `SELECT … FOR UPDATE`, on the wallet. The second request waits, then sees the new balance.
- **Optimistic alternative:** a `@Version` column. The write fails on a conflict and you retry. It's better when conflicts are rare; for money, pessimistic is simpler and safer.
- **Note:** locking solves **concurrency within one database**. It does not solve consistency across services or the broker.

### 2.14 Publish After Commit

- **What it means:** publish an event only after the database transaction has committed.
- **In SmartTrip (before):** `@TransactionalEventListener(phase = AFTER_COMMIT)`. Consumers never saw an event for a rolled-back booking, but if RabbitMQ was down at that moment the event was **lost** (only logged).
- **Now:** replaced by the Transactional Outbox ([§3.1](#31-transactional-outbox)). The event row commits with the booking, and the relay publishes it after commit, however long the broker is down.

### 2.15 Health Checks, Resilient Startup & Correlation IDs

- **Health endpoints** report the status of dependencies (database, broker, vector store). Docker Compose uses them for `depends_on: service_healthy`, and Kubernetes uses them for liveness and readiness probes.
- **Resilient startup:** the AMQP consumers connect in the background with backoff and auto-reconnect, so the HTTP API starts even when RabbitMQ is down.
- **Correlation ID:** the gateway creates or forwards `X-Request-Id`, and it travels into the AMQP headers and the logs of both services. That lets you follow one request across the whole system.

### 2.16 Externalized Configuration (12-factor)

- All configuration comes from environment variables with sensible local defaults, and no secrets are in the repo. `.env.example` documents every variable. Queue and exchange names live in config ([application.yml](../booking-service/src/main/resources/application.yml), [app-config.ts](../ai-service/src/config/app-config.ts)), never in code.

---

## 3. Patterns not used (yet)

### 3.1 Transactional Outbox

> ✅ **Implemented in booking-service:** [OutboxWriter](../booking-service/src/main/java/com/smarttrip/booking/messaging/OutboxWriter.java) inserts into `outbox_events` in the booking transaction. [OutboxRelay](../booking-service/src/main/java/com/smarttrip/booking/messaging/OutboxRelay.java) polls with `FOR UPDATE SKIP LOCKED`, waits for publisher confirms, and retries with exponential backoff. The backlog appears in `/actuator/health`.

- **Problem (dual write):** saving to PostgreSQL and publishing to RabbitMQ are two separate systems, and no single transaction covers both. A commit can succeed while the publish fails.
- **Solution:** write the event into an `outbox` table **in the same transaction** as the business data. A background relay then publishes unpublished rows and marks them as sent.

  ```
  ┌─────────────── one DB transaction ───────────────┐
  │ debit wallet + insert booking + insert outbox row │
  └───────────────────── COMMIT ─────────────────────┘
  Relay: SELECT … WHERE published_at IS NULL FOR UPDATE SKIP LOCKED
         → publish → wait for confirm → mark published
  ```

- **Guarantee:** at-least-once publishing, so consumers must be idempotent. SmartTrip's already are.
- **Why the alternatives don't solve it:**

  | Alternative | Why it isn't enough |
  |---|---|
  | DLQ | Only handles messages that **already reached** the broker |
  | Locking | Solves concurrency inside one database, not the database-to-broker hand-off |
  | Bounded retries | The event lives in memory, so a long outage or a crash still loses it |
  | Circuit breaker | Fails fast; without a durable fallback it drops events faster |

- **Polling vs CDC:** CDC (Debezium) needs Kafka Connect, which this project's "no Kafka" rule rules out. So use a polling relay.
- **Fit:** ✅ **Recommended next step**: it closes the only known reliability gap.

### 3.2 Circuit Breaker

- **Problem:** during a long outage, every call waits for timeouts and retries. Threads and connections pile up, and the failure spreads to the callers (cascading failure).
- **Solution:** a state machine around a dependency:

  ```
  CLOSED ──failures pass threshold──► OPEN (fail instantly → fallback)
     ▲                                    │ after cooldown
     └──── test call OK ──── HALF-OPEN ◄──┘   (test call fails → OPEN)
  ```

- **Retries vs circuit breaker:** retries assume the failure is **brief**; a breaker assumes it's **ongoing**. Use both, with retries inside the breaker.
- **Fit:** ✅ **Good fit** for ai-service → Gemini (the fallback already exists) and ai-service → booking-service (the chat tools). Libraries: opossum (Node), Resilience4j (Java).
- **Caution:** never fall back to mock **embeddings**. Fake vectors would corrupt the RAG store, so embedding calls should fail fast instead.

### 3.3 Saga

- **Problem:** one business operation spans **several services, each with its own database**. No ACID transaction covers them, and two-phase commit (2PC) is slow and tightly coupled.
- **Solution:** a sequence of **local transactions**. If a step fails, **compensating actions** undo the earlier steps in business terms (refund, cancel). The system is **eventually consistent**.
- **Two styles:**

  | Choreography | Orchestration |
  |---|---|
  | Services react to each other's events | A central orchestrator sends commands |
  | Loosely coupled, but the flow is hard to see | The flow is in one place, but it's an extra component |

- **Fit:** ❌ **Not needed today.** The wallet debit and the booking insert are in the **same database**, so one `@Transactional` gives all-or-nothing. The briefing is an add-on, so if it fails there's nothing to undo.
- **Would become needed if:** the wallet moved to its own service, or a step after payment could reject the booking. A `booking.cancelled` event with a refund would be the first compensation step.

### 3.4 CQRS (Command Query Responsibility Segregation)

- **What it means:** separate models for **writes** (commands, business rules) and **reads** (queries, screen-shaped data), possibly in separate stores kept in sync by events.
- **Levels:** (1) separate code paths, (2) separate read tables, (3) separate read databases, which makes the read side eventually consistent.
- **Fit:** ❌ **Not used.** One `Booking` model serves both POST and GET. Separate request and response DTOs and the async `ai_briefing` look similar, but they're not CQRS.
- **Would fit if:** reads grow heavily ("My Trips" as a projection built from `booking.*` events), or for full-text hotel search or analytics.

### 3.5 Event Sourcing

- **What it means:** store **every change as an event** in an append-only log. The current state is computed by replaying the events (like a bank statement).
- **Benefits:** a full audit trail, rebuilding the state at any point in time, new projections built later, and no dual write.
- **Costs:** complex, needs event versioning ("upcasting"), snapshots and projections, and makes hard deletes difficult (GDPR).
- **Fit:** ❌ **Not used.** SmartTrip is **event-driven** (events for communication) but **not event-sourced**: tables hold the current state, and RabbitMQ deletes messages once they're acked.
- **Lighter alternative:** a `wallet_transactions` ledger table written alongside the balance update.

### 3.6 Other patterns worth knowing

| Pattern | What it is | Fit for SmartTrip |
|---|---|---|
| **Service Discovery** | Services find each other's addresses dynamically (Eureka, Consul) | Not needed: Docker DNS and Kubernetes Services do it |
| **Backend for Frontend (BFF)** | One API layer per client type (web, mobile) | Not needed: a single web client |
| **Bulkhead** | Isolate resources (connection pools, threads) per dependency so one can't starve the others | Could pair with a circuit breaker later |
| **Strangler Fig** | Gradually replace a monolith by routing features to new services | Not applicable: the project started as microservices |
| **Sidecar / Service Mesh** | Proxies (Istio, Linkerd) handle mTLS, retries and metrics outside the app | Overkill at this size |
| **Rate Limiting** | Limit requests per client or time window at the edge | Useful: protects the Gemini free-tier quota (`limit_req` in Nginx) |

---

## 4. Glossary of microservices terms

### Synchronous vs asynchronous communication
- **Synchronous:** the caller **waits** for the response before continuing (REST). Like a phone call.
- **Asynchronous:** the caller sends a message and **continues** without waiting for the work to finish (RabbitMQ). Like a text message.
- In SmartTrip, the RabbitMQ flow is asynchronous. The publish itself waits a few milliseconds for the broker's confirm (delivery), but never for the consumer (processing).

### `async/await` is not "asynchronous messaging"
- `async/await` means **non-blocking I/O inside one program**. At `await`, the function pauses but Node keeps serving other requests.
- `await fetchWithRetry(...)` is still **synchronous communication** between services, because the caller needs the answer.
- Truly blocking code (`readFileSync`) freezes the whole process.

### Message broker, exchange, queue, routing key, binding
- **Broker:** the server that receives, stores and delivers messages (RabbitMQ).
- **Exchange:** where producers publish. Its type decides the routing: **direct** (exact key), **topic** (pattern match, `booking.*`), **fanout** (to every bound queue).
- **Queue:** stores messages until a consumer acks them.
- **Routing key:** a label on the message, like `booking.confirmed`.
- **Binding:** the rule "the queue receives messages whose key matches this."
- **Queue vs topic:** in RabbitMQ you use **both**. Producers publish to a topic **exchange**, and each consumer reads from its own **queue**.

### Point-to-point vs publish/subscribe vs competing consumers
- **Point-to-point:** one message, one consumer.
- **Publish/subscribe:** one event is copied to every subscribed queue.
- **Competing consumers:** several copies of the **same** service share one queue and split the messages between them, which is how you scale horizontally.

### Ack, nack, requeue, prefetch
- **Ack:** "I processed it, delete it."
- **Nack / reject:** "I couldn't process it." With `requeue=false` it's dead-lettered; with `requeue=true` it goes back to the queue (risks a loop).
- **Prefetch:** the most unacked messages a consumer can hold at once.

### Publisher confirms & `mandatory`
- **Confirm:** the broker acknowledges to the **producer** that it stored the message.
- **`mandatory=true`:** an unroutable message (no matching queue) is returned to the producer instead of being dropped silently.

### Delivery guarantees
| Guarantee | Meaning |
|---|---|
| **At-most-once** | May be lost, never duplicated (auto-ack) |
| **At-least-once** | Never lost (if it reached the broker), may be duplicated. SmartTrip uses this |
| **Exactly-once** | Hard to achieve in distributed systems. In practice you get *at-least-once + idempotency = effectively once* |

### Durable queue / persistent message
- **Durable queue:** the queue survives a broker restart.
- **Persistent message:** the message is written to disk. You need **both** for a message to survive a restart.

### Poison message
A message that always fails. If it's requeued, it loops forever. The fix is bounded retries, then the DLQ.

### Dual write problem
Writing to two systems (database + broker) without one transaction covering both, so one can succeed while the other fails. Fixed by the **Transactional Outbox**.

### Idempotency
Applying an operation several times has the same effect as applying it once. It's done with eventId de-duplication or state-based guards.

### ACID vs BASE / eventual consistency
- **ACID:** one transaction that is all-or-nothing and immediately consistent (inside one database).
- **Eventual consistency:** across services, the data **becomes** consistent after a short delay. For example, the booking exists immediately and the briefing appears a few seconds later.

### Distributed transaction / 2PC
Two-phase commit: a coordinator locks every participant until they all agree. It's avoided in microservices because it's slow, tightly coupled, and brokers don't support it. **Sagas** replace it.

### Compensating transaction
A new action that undoes an earlier one **in business terms** (a refund is not a rollback). It's the core of the saga pattern.

### Choreography vs orchestration
- **Choreography:** services react to events, with no central controller. SmartTrip uses this.
- **Orchestration:** a coordinator tells each service what to do.

### Bounded context & aggregate (DDD terms)
- **Bounded context:** a part of the domain with its own model and language. Here, the booking context and the AI context.
- **Aggregate:** a cluster of entities changed together as one unit (Booking). Events are named after aggregates: `booking.confirmed`.

### Loose coupling & high cohesion
- **Loose coupling:** services know as little as possible about each other (only contracts).
- **High cohesion:** everything about one business capability lives in one service.

### Load balancer vs API gateway vs Ingress
| | Load balancer (L4) | Ingress / Nginx gateway (L7) | Full API gateway (Kong, AWS) |
|---|---|---|---|
| Spreads load across copies | ✅ | ✅ | ✅ |
| Routes by path or host | ❌ | ✅ | ✅ |
| TLS, timeouts, body size, streaming | ❌ | ✅ | ✅ |
| Auth, API keys, quotas, response combining | ❌ | Partly | ✅ |

SmartTrip uses Nginx in Docker Compose and Ingress in Kubernetes. A full API gateway would be overkill, since the project has no authentication.

### Horizontal vs vertical scaling
- **Horizontal:** more copies (pods), with load balancing or competing consumers.
- **Vertical:** a bigger machine.

### Health checks: liveness vs readiness
- **Liveness:** "Is the process alive?" If not, restart it.
- **Readiness:** "Can it serve traffic now (database and broker reachable)?" If not, stop sending it requests.

### Observability
- **Logs:** what happened (with `eventId`, `bookingRef`, `X-Request-Id`).
- **Metrics:** numbers over time (queue depth, latency).
- **Traces:** one request's path across services (correlation ID, OpenTelemetry).

### Polyglot (programming and persistence)
- **Polyglot programming:** each service uses the best language for its job (Java for transactions, Node for AI streaming).
- **Polyglot persistence:** each service uses the best storage for its job (PostgreSQL, pgvector, Qdrant).

### Optimistic vs pessimistic locking
- **Pessimistic:** lock on read (`SELECT … FOR UPDATE`); others wait. SmartTrip uses it for the wallet.
- **Optimistic:** no lock; a `@Version` check on write, and retry on conflict.

---

## 5. Roadmap

| Priority | Addition | Pattern | Why |
|---|---|---|---|
| ✅ 1 | Outbox table + polling relay in booking-service | **Transactional Outbox** | Done: closes the "event lost if RabbitMQ is down" gap |
| 🔴 2 | Breakers around Gemini and booking-service calls in ai-service | **Circuit Breaker** | Fail fast during outages; the fallback already exists |
| 🔴 3 | DLQ inspect/replay tooling + alert when depth > 0 | DLQ operations | Dead messages are currently noticed by no one |
| 🟠 4 | `booking.cancelled` + wallet refund | Choreography + **compensation** | First saga step (use the `add-domain-event` skill) |
| 🟠 5 | `wallet_transactions` ledger | Lightweight **Event Sourcing** idea | Audit trail for money |
| 🟠 6 | "My Trips" read model from `booking.*` events | **CQRS** (level 2) | Optional, mainly for learning |
| 🟠 7 | Separate wallet-service | **Saga** | Big change: makes booking + payment a real distributed transaction |
| 🟢 8 | Push the briefing to the browser (SSE / WebSocket) instead of polling | Event notification | Instant badge, no polling |
| 🟢 9 | Rate limiting on `/api/ai/*` | Rate Limiting | Protects the Gemini quota |
| 🟢 10 | Metrics + tracing (Micrometer, OpenTelemetry) | Observability | Queue depth, retries, end-to-end latency |
| 🟢 11 | Contract tests (Java record ⇄ zod) | Consumer-driven contracts | Catches contract drift automatically |
| 🟢 12 | 2+ copies of ai-service | Competing consumers | Shows horizontal scaling |

**Constraints to respect:** no Redis, Kafka, Python or authentication (see [CLAUDE.md](../CLAUDE.md)).

---

## 6. Interview cheat sheet

**Why does SmartTrip use RabbitMQ?**
To connect the services through events on a topic exchange. Writing the AI briefing is slow and non-critical, so it happens asynchronously. Bookings succeed even when ai-service or Gemini is down, and the briefing arrives later.

**What happens if ai-service is down during a booking?**
The booking commits and the event waits in the durable queue. When ai-service comes back it processes the backlog, and idempotency prevents duplicates.

**What if RabbitMQ is down during a booking?**
The booking commits and so does its row in `outbox_events`. The relay keeps retrying with backoff, and publishes the event once the broker is back. The event is not lost.

**How do you avoid processing a message twice?**
Manual acks with at-least-once delivery, plus idempotent consumers: eventId de-duplication (`processed_events`) and a state guard (`WHERE ai_briefing IS NULL`).

**DLQ vs outbox?**
The DLQ handles messages that reached the broker but failed while being consumed. The outbox handles events that never reached the broker.

**Retry vs circuit breaker?**
A retry handles a brief failure for one call. A breaker handles an ongoing failure for all calls, so they fail fast. Put retries inside the breaker.

**Do you need a saga here?**
No. The wallet and bookings share one database, so a local ACID transaction is enough. You'd need a saga if the wallet moved to its own service.

**Event-driven vs event sourcing?**
Event-driven uses events to **communicate**. Event sourcing uses events as the **stored source of truth**. SmartTrip is event-driven only.

**Why DTOs instead of returning entities?**
To prevent over-posting (the client can't send a price), avoid leaking internals and lazy-loading problems, and keep the API stable while the schema changes.

**Why the Strategy pattern?**
To swap the LLM (Gemini or mock) or the vector store (pgvector or Qdrant) by configuration without touching business logic. It also enables offline demos and tests.
