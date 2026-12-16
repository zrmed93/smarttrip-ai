# SmartTrip AI – frontend

Angular 22 (standalone, Signals, zoneless, `@if`/`@for`) + Tailwind CSS v4. Design and API contracts: [DESIGN.md](DESIGN.md).

Requires Node `^22.22.3 || ^24.15.0 || >=26` (Angular CLI 22).

| Command | What it does |
|---|---|
| `npm start` | Dev server on http://localhost:4200. `proxy.conf.json` forwards `/api/ai` → :3000 and `/api/core` → :8080 |
| `npm run build` | Production build into `dist/frontend/browser` |
| `npx ng test --watch=false` | Vitest unit tests |
| `docker compose up -d --build` (repo root) | Full stack; open the gateway at http://localhost (`GATEWAY_PORT`, default 80) |

The app only calls relative URLs (`/api/ai/*`, `/api/core/*`), so the same build works behind the
Nginx gateway and through the dev-server proxy.
