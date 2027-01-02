# ── Insight Swarm — Multi-stage build ──────────────────────────────────
#
# Stage 1: Install pnpm workspace dependencies (root + frontend)
# Stage 2: Build frontend static assets with Vite
# Stage 3a: Compile backend TypeScript and prune devDependencies
# Stage 3b: Backend API runtime image (compiled JS, prod deps only, non-root node user)
# Stage 4: Non-root Nginx serves frontend SPA and reverse-proxies /api to backend
#

# ── Stage 1: workspace dependencies ────────────────────────────────────────
FROM node:22-alpine AS deps

RUN npm install -g pnpm@12.30.1

WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY frontend/package.json ./frontend/package.json
RUN pnpm install --frozen-lockfile

# ── Stage 2: frontend build ───────────────────────────────────────────────
FROM deps AS frontend-build

COPY shared/ ./shared/
COPY frontend/ ./frontend/

ARG VITE_API_URL=""
ARG VITE_DEMO_MODE="false"
ENV VITE_API_URL=${VITE_API_URL}
ENV VITE_DEMO_MODE=${VITE_DEMO_MODE}

RUN pnpm --dir frontend exec vite build

# ── Stage 3a: backend build & prod prune ──────────────────────────────────
FROM deps AS backend-build

COPY tsconfig.json tsconfig.build.json ./
COPY shared/ ./shared/
COPY backend/ ./backend/

RUN pnpm build:backend && pnpm prune --prod

# ── Stage 3b: backend API runtime ─────────────────────────────────────────
FROM node:22-alpine AS backend

WORKDIR /app

COPY --from=backend-build /app/node_modules ./node_modules
COPY --from=backend-build /app/dist ./dist
COPY package.json ./

USER node

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${API_PORT:-3000}/api/health || exit 1

CMD ["node", "dist/backend/serve.js"]

# ── Stage 4: nginx (non-root frontend SPA + /api reverse proxy) ───────────
FROM nginxinc/nginx-unprivileged:alpine AS frontend

COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=frontend-build /app/frontend/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:8080/ || exit 1
