# Contributing to Insight Swarm

Thanks for your interest in contributing to Insight Swarm. Before making large changes, read [README.md](README.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) to understand the orchestrator-free design and hexagonal boundaries.

---

## Prerequisites

- **Demo mode, frontend work, and unit tests:** Node.js `22+` and `pnpm 12+`.
- **Full live stack (backend + agents):** Docker (for PostgreSQL 16 with `pgvector` and RabbitMQ 4) and a [Gemini API key](https://aistudio.google.com/apikey).

Install dependencies once from the repository root (`pnpm-workspace.yaml` covers both `.` and `frontend`):

```bash
pnpm install
```

---

## Local Development Workflows

### Frontend & Interactive Demo Mode (No API Key or Docker)

Start Vite in self-contained demo/replay mode:

```bash
pnpm dev:demo
```

Build and preview the static demo bundle:

```bash
pnpm build:demo
pnpm preview:demo
```

### Full Live Stack

```bash
cp .env.example .env
# Set GEMINI_API_KEY in .env

pnpm infra          # Start Postgres (pgvector) + RabbitMQ via docker-compose.dev.yml
pnpm db:init        # Apply the 9-table schema (idempotent)
pnpm dev:full       # Run API server (port 3000) and Vite frontend (port 5173)
```

Useful local infrastructure and container commands:

```bash
pnpm db:reset       # Drop and recreate schema
pnpm db:shell       # Open interactive psql session
pnpm infra:logs     # Tail Postgres and RabbitMQ logs
pnpm infra:status   # Check local container health
pnpm infra:down     # Stop containers and remove dev volumes
pnpm kill-ports     # Optional manual helper to free local ports 3000 and 5173
pnpm compose:up     # Build and start full Docker Compose stack
pnpm compose:down   # Stop full Docker Compose stack
```

For quicker end-to-end swarm runs during development, override defaults in `.env` or your shell:

```bash
MAX_ROUNDS=2 MAX_TURNS_PER_ROUND=8 pnpm dev:full
```

---

## Repository Layout & Architectural Rules

```text
shared/                  Canonical types and agent definitions shared across backend and frontend
backend/
  domain/                Domain events, agent configs, and port interfaces
  application/           swarm-runner, SwarmAgent, AdkRunner, prompt builder, tools, summary & followup services
  infrastructure/        Composition root (bootstrap.ts), Hono HTTP/SSE, PostgreSQL, RabbitMQ, embeddings, resilience
  serve.ts               Process entrypoint and graceful shutdown handler
frontend/                React 19 + Vite + Tailwind CSS 4 + Zustand + Sigma.js dashboard
docs/                    Technical architecture documentation
```

### Hexagonal Dependency Rules

Maintain strict layer boundaries across all changes:

1. **`shared/`** is the single source of truth for cross-boundary types and built-in agent definitions. Never import from `backend/` or `frontend/` inside `shared/`.
2. **`backend/domain/`** defines domain contracts and port interfaces. It may import from `shared/`, but never from `backend/application/` or `backend/infrastructure/`.
3. **`backend/application/`** implements swarm behavior against domain ports. It must never import from `backend/infrastructure/`.
4. **`backend/infrastructure/`** implements concrete adapters. Instantiate and wire concrete infrastructure classes only in `backend/infrastructure/bootstrap.ts` and HTTP server/route setup under `backend/infrastructure/http/`.

---

## Code Conventions

- **ESM-only (`"type": "module"`):** Always include `.js` extensions on relative imports in `backend/` and `shared/` (for example, `import { getEnv } from './env.js';`).
- **`node:` protocol:** Always prefix Node.js built-in imports with `node:` (for example, `node:crypto`, `node:fs`, `node:events`). Biome enforces this as an error.
- **Strict TypeScript:** `strict: true` is enabled across backend and frontend. Avoid `any` (`noExplicitAny: "error"`), use `import type` for type-only imports (`useImportType: "error"`), and keep zero unused imports or variables.
- **Formatting & Linting (Biome):** Tabs (`indentWidth: 2`), `120`-character line width, single quotes in `backend/` and `shared/`, and double quotes in `frontend/`. Run `pnpm check:fix` to auto-format.
- **Frontend data seam:** Route all client reads, writes, and Q&A through `frontend/src/lib/data-source.ts` so static demo builds exclude live `/api/*` code paths. Keep graph libraries (`sigma`, `graphology`) lazy-loaded behind `React.lazy` or dynamic imports.
- **Tests:** Co-locate unit and route tests beside the module under test (`*.test.ts`). All tests in `pnpm test` must run completely offline without PostgreSQL, RabbitMQ, or live Gemini calls.

---

## Quality Gates

Run all six checks before opening a pull request:

```bash
pnpm typecheck                            # Strict TypeScript checks (root + frontend)
pnpm check                                # Biome lint + format verification
pnpm test                                 # Offline Vitest test suite
pnpm build:backend                        # Backend TypeScript compilation (alias: pnpm build)
VITE_DEMO_MODE=false pnpm build:frontend  # Live frontend Vite production build
pnpm build:demo                           # Static demo Vite production build
```

---

## Pull Request Guidelines

- Keep pull requests focused on one logical change.
- Add or update tests for behavior changes, bug fixes, and new validation rules.
- Update affected documentation (`README.md`, `docs/ARCHITECTURE.md`, `.env.example`) in the same pull request.
- Never commit secrets, API keys, or `.env` files.
- Describe the problem, approach, and verification commands run in the pull request description.
