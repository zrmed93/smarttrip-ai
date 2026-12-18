# syntax=docker/dockerfile:1
# =============================================================================
# SmartTrip AI - frontend (Angular 22) multi-stage image
#   1. build: node:22-alpine compiles the app (Angular CLI 22 needs Node >= 22.22.3)
#   2. serve: nginx:alpine serves the static files; the gateway routes / here
# =============================================================================

# ---- 1. build ---------------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY angular.json tsconfig.json tsconfig.app.json .postcssrc.json ./
COPY public ./public
COPY src ./src
RUN npm run build

# ---- 2. serve ---------------------------------------------------------------
FROM nginx:alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/security-headers.conf
COPY --from=build /app/dist/frontend/browser /usr/share/nginx/html
EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1/healthz || exit 1
