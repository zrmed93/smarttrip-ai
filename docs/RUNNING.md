# Running SmartTrip AI — step by step

This guide covers two ways to run the project:

- **Option A: everything in Docker.** One command runs all services. Use it for demos and first-time setup.
- **Option B: local development.** Postgres and RabbitMQ run in Docker; the three apps run on your machine with hot reload. Use it while coding.

At the end: [Using the app](#using-the-app), [Stopping and resetting](#stopping-and-resetting) and [Troubleshooting](#troubleshooting).

---

## Prerequisites

| Tool | Version | Needed for |
|---|---|---|
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | recent, running | Option A and Option B |
| [Git](https://git-scm.com/) | any | cloning the repo |
| [Java JDK](https://adoptium.net/) | 21+ | Option B only (booking-service) |
| [Node.js](https://nodejs.org/) | 22.22+ or 24.15+ | Option B only (ai-service, frontend) |

You don't need Maven installed; the project ships its own wrapper (`mvnw` / `mvnw.cmd`).

**Gemini API key (optional).** Get a free key at https://aistudio.google.com/apikey. Without one, the AI runs in **offline demo mode** (mock answers), and everything else still works.

---

## Option A: everything in Docker (recommended)

### 1. Get the code

```bash
git clone <repo-url> smarttrip-ai
cd smarttrip-ai
```

### 2. Create your `.env`

```bash
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env
```

Open `.env` and set your Gemini key, if you have one:

```dotenv
GEMINI_API_KEY=your-key-here
```

Everything else has working defaults.

### 3. Start the stack

```bash
docker compose up --build
```

The first build takes **3–8 minutes** (it downloads Maven and npm dependencies). Later starts take seconds.

Services start in this order, each waiting for the previous ones to be healthy:

```
postgres + rabbitmq  →  booking-service + ai-service  →  frontend  →  gateway
```

### 4. Check that everything is healthy

In a second terminal:

```bash
docker compose ps
```

All 6 services should show `(healthy)`:

```
smarttrip-postgres          Up (healthy)
smarttrip-rabbitmq          Up (healthy)
smarttrip-booking-service   Up (healthy)
smarttrip-ai-service        Up (healthy)
smarttrip-frontend          Up (healthy)
smarttrip-gateway           Up (healthy)
```

### 5. Open the app

| URL | What |
|---|---|
| **http://localhost** | The app |
| http://localhost/api/core/swagger-ui.html | booking-service API docs (Swagger) |
| http://localhost/api/ai/health | ai-service status: LLM, database, vector store, RabbitMQ |
| http://localhost:15672 | RabbitMQ dashboard (login `smarttrip` / `smarttrip`, or your `.env` values) |

Check the AI mode at http://localhost/api/ai/health:
- `"llmProvider":"gemini"` means your key is working.
- `"llmProvider":"mock"` means offline demo mode (no key, or `LLM_PROVIDER=mock`).

Next: [Using the app](#using-the-app).

---

## Option B: local development (hot reload)

You'll use **4 terminals**: infrastructure, booking-service, ai-service and frontend.

### 1. Start only the infrastructure (terminal 1)

```bash
docker compose up -d postgres rabbitmq
docker compose ps             # wait until both are (healthy)
```

| Service | Address from your machine |
|---|---|
| PostgreSQL | `localhost:5433` (5433, not 5432, so it doesn't clash with a local Postgres) |
| RabbitMQ | `localhost:5672`, dashboard at http://localhost:15672 |

The first start creates two databases:

| Database | User / password (defaults) | Used by |
|---|---|---|
| `booking_db` | `booking_user` / `booking_pass` | booking-service |
| `ai_db` | `ai_user` / `ai_pass` | ai-service |

Both services' local defaults already point to these, so there's nothing to configure.

> If you changed `BOOKING_DB_PASSWORD` / `AI_DB_PASSWORD` / `RABBITMQ_PASSWORD` in `.env`, pass the same values to the apps below (`DB_PASSWORD`, `RABBITMQ_PASSWORD`).

### 2. Run booking-service (terminal 2)

```bash
cd booking-service
./mvnw spring-boot:run        # Windows: mvnw.cmd spring-boot:run
```

Ready when you see `Started BookingServiceApplication`. It listens on **http://localhost:8080** (Swagger: http://localhost:8080/api/core/swagger-ui.html).

You can also run `BookingServiceApplication` directly from your IDE (IntelliJ or VS Code).

### 3. Run ai-service (terminal 3)

```bash
cd ai-service
cp .env.example .env          # first time only; put your GEMINI_API_KEY in it
npm install                   # first time only
npm run start:dev
```

ai-service reads `ai-service/.env` automatically (not the root `.env`). Ready when you see `Nest application successfully started`. It listens on **http://localhost:3000** (health: http://localhost:3000/api/ai/health).

Traces (optional): `docker compose --profile observability up -d tempo grafana`, then set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://localhost:4318/v1/traces` in `ai-service/.env` and in booking-service's environment (e.g. the IDE run configuration). Without it, nothing is exported and the logs stay quiet.

### 4. Run the frontend (terminal 4)

```bash
cd frontend
npm install                   # first time only
npm start
```

Open **http://localhost:4200**. The dev server forwards `/api/ai` to `:3000` and `/api/core` to `:8080` (see `frontend/proxy.conf.json`), so no gateway is needed.

### Mixing Docker and IDE

You can run some services in Docker and others locally. For example, to run all of Docker except booking-service, which you run from the IDE:

```bash
# in .env: move Docker's booking-service off port 8080 so the IDE can use it
BOOKING_SERVICE_HOST_PORT=8081
```

---

## Using the app

### 1. Upload the travel policy (enables RAG)

In the left column, use **PDF Policy Uploader** and select `sample-docs/Corporate_Travel_Policy_2026.pdf`.

Or from a terminal:

```bash
curl -F "file=@sample-docs/Corporate_Travel_Policy_2026.pdf" http://localhost/api/ai/documents/upload
# Option B: use http://localhost:3000/api/ai/documents/upload
```

Expected response: `{"filename":"Corporate_Travel_Policy_2026.pdf", ..., "chunks":4, ...}`

### 2. Ask the AI about the policy

Type in the chat on the right:

- *"Are 5-star hotels allowed?"* → it should say they need prior written approval from the CTO or VP of Operations.
- *"What's the maximum nightly rate in Hammamet?"* → 240 TND
- *"Find me a hotel in Hammamet under 200 TND for 3 nights. Can I afford it?"*

### 3. See a policy violation

Ask for *"3 nights at Yasmine Beach Resort in Hammamet"*, then click **Generate Official Itinerary**. The card shows a policy violation: 5★, and 395 TND is over the 240 TND cap.

### 4. Book a compliant trip

Ask for *"3 nights at Les Orangers Garden Hotel in Hammamet"*, click **Generate Official Itinerary**, then **Confirm & Pay with Wallet**.

- The wallet drops from **1,500.00** to **1,020.00 TND** immediately.
- A few seconds later, the trip in **My Trips** shows an **AI Briefing** badge with a packing list, local tips and useful phrases.

### 5. Watch the events (optional)

```bash
docker compose logs -f booking-service ai-service | grep -E "eventId|bookingRef"
```

In the RabbitMQ dashboard (http://localhost:15672 → *Queues*), look at:
- `smarttrip.booking.confirmed`: booking-service → ai-service
- `smarttrip.booking.briefed`: ai-service → booking-service
- `smarttrip.dlq`: failed messages (should stay at 0)

**Follow one booking across both services.** Every response carries an `X-Request-Id` header (open DevTools → Network → the `bookings` request → Response headers). Every log line handled for that request carries it too, as `[req=…]`, including the AMQP hops:

```bash
docker compose logs booking-service ai-service | grep <the X-Request-Id>
```

### 6. Metrics, traces and dashboard (optional)

```bash
docker compose --profile observability up -d
```

- **Grafana**: http://localhost:3001. The home dashboard is *SmartTrip overview*: bookings, outbox backlog, DLQ depth, circuit breakers, HTTP latency, Gemini calls and tokens, RAG results, queues. Anonymous access is read-only; log in as `admin` / `admin` (or `GRAFANA_ADMIN_PASSWORD`) to edit.
- **Prometheus**: http://localhost:9090. *Status → Targets* should list booking-service, ai-service, rabbitmq and rabbitmq-queues as UP. *Alerts* lists the alert rules.

Panels for Gemini calls, RAG and events stay empty until the first chat or booking after a restart.

**See one booking as a trace.** The same profile starts Grafana Tempo. Every log line also carries the trace id (`[req=… trace=…]`).

1. Make a booking (or a chat turn) and copy its `X-Request-Id` from DevTools.
2. In Grafana open **Explore**, pick the **Tempo** data source, choose *TraceQL* and run:
   ```
   { span.smarttrip.request_id = "<the X-Request-Id>" }
   ```
   Or paste the `trace=` id from a log line into the *Trace ID* field.
3. Open the trace: the HTTP request, the outbox publish, ai-service's consumer with its database and Gemini spans, the `booking.briefed` publish and booking-service's listener, all in one tree. Spans hold ids, routes, outcomes and token counts, never chat text or model output.

Tempo indexes new spans after a few seconds; search again if the trace is not there yet. *Explore → Tempo → Service Graph* shows the services and their call rates.

**Running without the profile?** Tracing still works (trace ids in the logs) and spans are simply dropped. booking-service then logs a periodic `Failed to export spans` error; add `TRACING_EXPORT_ENABLED=false` to `.env` to silence it.

---

## Stopping and resetting

| Goal | Command |
|---|---|
| Stop, keep data | `docker compose down` |
| Stop and **delete all data** (DBs, queues, uploaded policies) | `docker compose down -v` |
| Rebuild after code changes | `docker compose up --build` |
| Rebuild one service | `docker compose up -d --build ai-service` |
| Follow logs | `docker compose logs -f` (or `logs -f ai-service`) |

The databases and seed data (8 hotels, demo user with 1,500 TND) are created **only on the first start of an empty volume**. To get back to a clean demo state, run `docker compose down -v`.

---

## Running the tests

```bash
# booking-service: unit + integration tests (integration tests need Docker running)
cd booking-service && ./mvnw clean verify            # Windows: mvnw.cmd clean verify

# ai-service
cd ai-service && npm install && npm run build && npm test

# frontend
cd frontend && npm install && npx ng test --watch=false
```

---

## Troubleshooting

**`Bind for 0.0.0.0:80 failed: port is already allocated`**
Something else uses port 80 (IIS, Skype, another web server). Add `GATEWAY_PORT=8000` to `.env`, run `docker compose up -d`, and open http://localhost:8000.

**Other port conflicts (5433, 5672, 15672, 8080, 3000)**
Change the matching variable in `.env`: `POSTGRES_HOST_PORT`, `BOOKING_SERVICE_HOST_PORT`, `AI_SERVICE_HOST_PORT`. Or stop the program that uses the port.

**502 Bad Gateway right after rebuilding one service**
Nginx resolves the service addresses when the gateway starts, and a rebuilt container can get a new IP. Recreate the gateway: `docker compose up -d --force-recreate gateway`.

**`database "booking_db" does not exist`, or `password authentication failed`**
Your Postgres volume was created by an older version of the project, or with different passwords. Reset it (this deletes local data):
```bash
docker compose down -v
docker compose up --build
```

**The AI answers say "Offline demo mode"**
No Gemini key reached ai-service.
- Docker: check `GEMINI_API_KEY=` in the root `.env`, then `docker compose up -d ai-service`.
- Local: check `ai-service/.env`.
- Then confirm with http://localhost/api/ai/health: `"llmProvider":"gemini"`.

**The AI Briefing badge never appears**
- Check http://localhost/api/ai/health: `"rabbitmq":"up"`.
- Look for errors: `docker compose logs ai-service booking-service | grep -i -E "error|dead"`.
- Check whether messages landed in `smarttrip.dlq` in the RabbitMQ dashboard.

**The chat answers ignore the policy**
Upload the PDF first (step 1 of [Using the app](#using-the-app)). The upload must be done again after `docker compose down -v`.

**A service stays `unhealthy` or keeps restarting**
```bash
docker compose logs <service-name>
```
booking-service can take up to about 40 seconds on first start (JVM startup).

**The first build is very slow or fails downloading dependencies**
Check your internet connection or proxy, then retry with `docker compose build --no-cache <service>`.
