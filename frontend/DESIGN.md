# SmartTrip AI – Frontend Design (Milestone 4)

Status: draft for review, before scaffolding. Contracts below are copied from the current
ai-service / booking-service code; if a backend changes, update this file in the same commit.

## 1. Goals and non-goals

- Single-page Angular 22 app (standalone components, Signals, zoneless, `@if`/`@for`, Tailwind CSS).
- Talks only to **relative** URLs (`/api/ai/*`, `/api/core/*`) so it works unchanged behind the
  Nginx gateway. No absolute hosts, no environment files with URLs.
- Demo user is hard-wired: `DEMO_USER_ID = 1` (one constant, `src/app/core/config.ts`). No auth.
- Non-goals: routing (`--routing=false`), i18n, auth, state libraries (NgRx etc.), SSR.

## 2. Layout

```
┌───────────────────────────── header: SmartTrip AI · LLM provider badge ─────────────────────────────┐
├──────────── sidebar (lg: 380px) ─────────────┬──────────────────── workspace (flex-1) ────────────────┤
│ WalletCard      Ahmed Ben Ali · 1,500.00 TND │ ChatPanel   streaming messages, tool-call chips,     │
│ PolicyUploader  drop PDF → "42 chunks, 6 pp" │             input box, Stop button                   │
│                 list of uploaded policies    ├───────────────────────────────────────────────────────┤
│ TripsList       booking cards                │ ItineraryPanel                                        │
│                 [⏳ Briefing pending] →       │   form: destination · nights · budget · preferences   │
│                 [✨ AI Briefing ready] (open) │   [Generate Official Itinerary]                       │
│                                              │   ComplianceBanner (green / red)                      │
│                                              │   HotelCards (chosen + alternatives in that city)     │
│                                              │   DaySchedule (day 1..n, activities, est. cost)       │
│                                              │   [Confirm & Pay with Wallet]                         │
└──────────────────────────────────────────────┴───────────────────────────────────────────────────────┘
```
Below `lg` the columns stack (sidebar first). Each box is one standalone component.

## 3. Folder structure

```
src/app/
  app.ts / app.html                 shell + two-column layout
  core/
    config.ts                       DEMO_USER_ID, POLL_INTERVAL_MS, ...
    api-error.ts                    toErrorMessage(HttpErrorResponse | unknown): string
    request-id.ts                   X-Request-Id for every /api call (interceptor + chat transport)
    models.ts                       TypeScript mirrors of the contracts in §4
  data/                             injectable services, state as signals
    wallet.store.ts  trips.store.ts  documents.store.ts  itinerary.store.ts
  features/
    wallet-card/  policy-uploader/  trips-list/  chat-panel/
    itinerary-panel/ (compliance-banner/, hotel-cards/, day-schedule/)
  shared/
    markdown.pipe.ts                marked → HTML (Angular's [innerHTML] sanitizer stays on)
    tnd.pipe.ts                     formats numbers as "1,500.00 TND"
```

## 4. API contracts used by the UI

All bodies are JSON unless noted. Money arrives as a JSON **number** (Java `BigDecimal`, 2 decimals).
The UI only **displays** money. It never computes a price that gets sent anywhere: the booking total
is computed server-side from `hotelId × nights`.

### booking-service (`/api/core`)

| Call | Response |
|---|---|
| `GET /wallets/1` | `Wallet { userId, fullName, balance, currency: "TND" }` |
| `GET /hotels?city=&maxPrice=` | `Hotel[] { id, name, city, stars, pricePerNight, freeCancellation }` |
| `GET /bookings/1` (newest first) | `Booking[] { id, bookingRef, userId, hotelId, hotelName, city, nights, totalCost, status: "CONFIRMED"\|"CANCELLED", aiBriefing: string\|null, aiBriefingReady: boolean, createdAt }` |
| `POST /bookings` body `{ userId, hotelId, nights }` (nights 1–30) | `201 { booking: Booking, remainingBalance }` |

Errors are RFC 7807 `application/problem+json`: `{ type, title, status, detail, timestamp, ... }`.
- `422` insufficient funds: adds `balance`, `required`.
- `400` validation: adds `errors: { field: message }`.
- `404` unknown hotel or wallet.

### ai-service (`/api/ai`)

| Call | Response |
|---|---|
| `POST /documents/upload` multipart, field **`file`**, PDF ≤ 20 MB | `201 { filename, pages, characters, chunks, replacedChunks, embeddingProvider, vectorStore }` |
| `GET /documents` | `{ filename, chunks }[]` |
| `POST /itinerary` body `{ destination, nights, budgetTND?, preferences?, userId? }` | `Itinerary` (below) |
| `POST /chat` body `{ messages: UIMessage[], userId? }` | **UI message stream** (SSE, header `x-vercel-ai-ui-message-stream: v1`), plus `X-LLM-Provider: gemini:… \| mock` |

```ts
interface Itinerary {
  destination: string; hotelId: number; hotelName: string; nights: number;
  totalCostTND: number;                    // = pricePerNight × nights, enforced server-side
  withinBudget: boolean;                   // totalCostTND <= min(budgetTND, wallet balance)
  policyViolationReason: string | null;    // non-null if over budget or over the policy nightly cap
  days: { day: number; title: string; activities: string[]; estimatedCost: number }[]; // length === nights
}
```

Errors are `{ statusCode, message }`. Variants:
- Validation (`400`): `message: "Validation failed"` plus `issues: [{ path, message }]`.
- Upload: `400` (not a PDF or missing file), `413` (too large), `422` (no extractable text, e.g. a scanned PDF).
- Itinerary: `404` (no hotels in that city; the message lists the available cities), `502` (booking-service down).

`core/api-error.ts` turns all of these into one display string. It checks, in order:
`detail`, `message` (string or string[]), `issues[]`, `errors{}`, then falls back to `"Request failed (status)"`.

## 5. State (Signals)

Each store is `providedIn: 'root'`, exposes **read-only** signals, and has explicit methods.
Nothing outside a store writes to its signals.

| Store | Signals | Methods / behaviour |
|---|---|---|
| `WalletStore` | `wallet`, `loading`, `error` | `load()` on start. `setBalance(remainingBalance)` after a payment (no refetch needed). |
| `TripsStore` | `trips`, `pendingCount` (computed) | `load()`, `add(booking)`, briefing polling (§6). |
| `DocumentsStore` | `documents`, `uploading`, `lastUpload`, `error` | `upload(file)`, then reload the list. |
| `ItineraryStore` | `request`, `itinerary`, `hotels`, `generating`, `paying`, `error`, `canPay` (computed) | `generate(req)`, `pay()`. |
| Chat | `Chat` instance from `@ai-sdk/angular` | lives in `ChatPanel`. Its `messages` / `status` are already signals. |

Plain `HttpClient` (`provideHttpClient(withInterceptors([requestIdInterceptor]))`; fetch is the default backend in Angular 22) returning
promises (`firstValueFrom`). Stores stay simple and there are no RxJS subscriptions to manage.
Zoneless works because every state change goes through a signal.

## 6. My Trips: async briefing badge

There's no push channel from the backend (no WebSocket or SSE for bookings), and adding one would
change the backend. So the UI **polls only while it is waiting**:

- After `load()` or `add()`: if any trip has `aiBriefingReady === false`, start polling
  `GET /api/core/bookings/1` every **3 s**.
- Stop when no trip is pending, or after **40 polls (~2 min)**. At that point, pending trips show
  "Briefing delayed" and a manual ↻ button. (The DLQ case: the briefing failed and will not arrive.)
- Pause while `document.hidden`. Only one timer at a time (guard flag). Cancel it in `DestroyRef`.
- Badge states: `⏳ Briefing pending` (amber, pulsing) → `✨ AI Briefing` (green). When ready,
  clicking it expands the briefing, rendered as markdown.

## 7. Chat

- Use `@ai-sdk/angular`'s `Chat` with `DefaultChatTransport({ api: '/api/ai/chat', body: { userId: DEMO_USER_ID } })`.
  The backend already accepts `{ id, role, parts }` UI messages (`chat.service.ts`).
  - Version check at install time: `ai` is `^7` in ai-service, so the Angular package must match that
    major version.
  - Fallback if it doesn't: a ~60-line `fetch` + `ReadableStream` parser for `data: {json}` lines that
    handles `text-delta`, `tool-*` and `error` chunks.
- Render each message part:
  - `text`: markdown.
  - `tool-searchHotels` / `tool-getWalletBalance` / `tool-searchTravelPolicy`: a small chip
    ("🔎 Searched hotels in Hammamet", spinner while `input-available`, ✓ on `output-available`).
- Controls:
  - Send is disabled while `status` is `submitted` or `streaming`.
  - Stop calls `chat.stop()`.
  - An error shows a banner with a Retry button (`chat.regenerate()`).
- Suggested prompts when empty: "What's our hotel policy cap per night?", "Find a hotel in Djerba
  under 250 TND", "Can I afford 3 nights in Hammamet?".
- The provider badge in the header comes from `GET /api/ai/health` (`llmProvider`, via `httpResource`).
  It shows "Offline demo mode" when the value is `mock`. (Simpler than reading `X-LLM-Provider`
  from a custom fetch, and it is visible before the first message.)
- The chat panel is loaded with `@defer (on idle)`: `ai` + `zod` (~218 kB) stay out of the initial
  bundle (331 kB raw / 92 kB transferred).

## 8. Itinerary and payment

**Form:**
- destination: `<select>` of the distinct cities from `GET /api/core/hotels`
- nights: 1–30, default 3
- budgetTND: optional
- preferences: optional, ≤ 500 chars

**Generate:** `POST /api/ai/itinerary`. In parallel, fetch `GET /api/core/hotels?city=<destination>`
to build the hotel cards.

**ComplianceBanner:**
- Green when `withinBudget && policyViolationReason === null`: "Within budget and travel policy".
- Red otherwise, showing `policyViolationReason`.

**HotelCards:**
- The chosen hotel (`hotelId`) is highlighted: stars, price per night, free-cancellation tag, and
  `totalCostTND`.
- The other hotels in that city are shown compact for comparison, with their `pricePerNight × nights`.
  They are **not selectable** (see open question 1).

**DaySchedule:** one card per day showing the title, the activities as a list, and `estimatedCost`.
The footer sums activity costs separately from the hotel total, labelled "estimate, not charged".

**Confirm & Pay** sends `POST /api/core/bookings { userId: 1, hotelId, nights }`.

`canPay` requires all of:
- an itinerary exists
- `withinBudget`
- `policyViolationReason === null`
- `wallet.balance >= totalCostTND`
- not currently paying

The button shows the amount: "Confirm & Pay 690.00 TND".

On success:
1. `WalletStore.setBalance(remainingBalance)`
2. `TripsStore.add(booking)`, which starts polling
3. show a success toast with the short `bookingRef`
4. clear the itinerary so the same plan can't be paid twice

On `422`: show "Insufficient funds: balance X, required Y" and reload the wallet.

## 9. Styling

- Tailwind (v4, via the Angular CLI setup), no component library.
- Palette:
  - slate neutrals and a teal primary
  - emerald for ok, rose for violations, amber for pending
- Cards: `rounded-2xl border bg-white shadow-sm`.
- Accessible: real `<button>`s and `<label>`s, `aria-live="polite"` on the chat log and the
  upload result, visible focus rings.

## 10. Build, dev and deployment

- **Scaffold:** `npx @angular/cli@latest new frontend --standalone --style=css --routing=false --skip-git --ssr=false`.
  `--ssr=false` stops the CLI from asking about server-side rendering. SSR is a non-goal: the app
  shows live per-user data with nothing to index, it is served as static files by nginx, and on the
  server the relative `/api/...` URLs would not resolve.
- **Node version:** Angular CLI 22.3 needs Node `^22.22.3 || ^24.15.0 || >=26`, both on the local
  machine and in the Docker build stage (`node:22-alpine` must resolve to 22.22.3 or later).
- **Dev:** `ng serve` on :4200 with `proxy.conf.json`:
  - `/api/ai` → `http://localhost:3000`
  - `/api/core` → `http://localhost:8080`

  Streaming works through the dev proxy. Because of the proxy the browser stays same-origin, so
  CORS isn't needed.
- **Dockerfile** (multi-stage):
  - `node:22-alpine`: `npm ci && npm run build`
  - `nginx:alpine`: serves `dist/frontend/browser` on :80, with
    - `try_files $uri /index.html`
    - long cache for hashed assets, `no-cache` for `index.html`
    - a `/healthz` endpoint for the compose healthcheck
- **docker-compose:** add the `frontend` service (internal port 80 only, not published: the app is
  opened through the gateway so it is same-origin with `/api/*`) and the `gateway` service
  (`nginx:alpine` with `gateway/nginx.conf`, host port `${GATEWAY_PORT:-8000}`, depends on all three
  services being healthy). The gateway config already routes `/` → `frontend:80`. Add
  `GATEWAY_PORT` to `.env.example`. The gateway also sets `X-Request-Id`
  (keeps the client's, or generates one) on every proxied request.
- **Done when:**
  - `npm run build` passes
  - the Docker image builds
  - the full flow works through the gateway: upload → chat → itinerary → pay → badge turns green
- **Tests:** a few Vitest unit tests (the Angular CLI default) for
  - `toErrorMessage`
  - `payBlockReason` (the Confirm & Pay rules)
  - the polling stop conditions

## 11. Open questions (defaults chosen, change before build if needed)

1. **Alternative hotels clickable?** Default: no. The itinerary request has no `hotelId`, so choosing
   another hotel would invalidate the server's compliance verdict. Letting the user pick one would
   need an optional `hotelId` added to `itineraryRequestSchema` (an additive backend change).
2. **Policy violation blocks payment?** Default: yes, a hard block. The alternative is to allow it
   with an "I acknowledge the violation" checkbox (soft block).
3. **Gateway host port:** default `8000` (port 80 is often taken on Windows).
