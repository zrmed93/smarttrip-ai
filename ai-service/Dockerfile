# syntax=docker/dockerfile:1
# =============================================================================
# SmartTrip AI - ai-service (NestJS, ESM) multi-stage image
# =============================================================================

# ---- 1. deps: full dependency tree for compilation ---------------------------
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---- 2. build: compile TypeScript -> dist/ -----------------------------------
FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json nest-cli.json ./
COPY src ./src
RUN npm run build

# ---- 3. prod-deps: runtime dependencies only ---------------------------------
FROM node:22-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ---- 4. runtime ---------------------------------------------------------------
FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/api/ai/health || exit 1

# --import loads the OpenTelemetry bootstrap (ESM loader hook + SDK) before the application.
# Export is controlled by OTEL_EXPORTER_OTLP_TRACES_ENDPOINT / TRACING_* (see src/tracing/tracing-settings.ts).
CMD ["node", "--import", "./dist/instrumentation.js", "dist/main.js"]
