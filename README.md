# Insight Swarm

**[Live Demo](https://insight-swarm.uid4oe.dev)** — explore 3 recorded 5-agent analyses with interactive replay, knowledge graph filtering, evidence chain backtracking, and follow-up Q&A. No API key or backend required.

Insight Swarm is an experiment in emergent multi-agent intelligence. Independent AI specialists research a topic in parallel, write findings to a shared knowledge graph, surface tensions in each other's work, form cross-agent connections, and synthesize theses through structured debate. No central manager directs them. Insights emerge from the graph.

The question driving this project: **what happens when you replace a central orchestrator with a shared knowledge graph and let agents figure it out?**

## Interactive Demo & Replay Mode

Explore the full dashboard at **[insight-swarm.uid4oe.dev](https://insight-swarm.uid4oe.dev)** or run the self-contained demo locally with zero API keys, databases, or Docker containers:

```bash
pnpm install
pnpm dev:demo
```

Build and preview the static demo bundle locally:

```bash
pnpm build:demo
pnpm preview:demo
```

### Included Recorded Analyses

Demo mode ships with 3 complete 5-agent due diligence runs:

- **Due diligence on acquiring OpenAI**
- **Due diligence on SpaceX Series B investment**
- **Due diligence on Stripe IPO**

### Interactive Exploration Features

- **Emergence & Tension Analytics** — monitor cross-agent link percentage, the 30% challenge rule gauge, and the 15–50% contradiction balance band. Inspect round-by-round graph maturity, the Thesis × Agent vote matrix, collaboration highlights, and quick-jump contested theses or contradictions.
- **Evidence-Chain Knowledge Graph** — explore a non-overlapping proportional layout with stable labels and a visual legend. Hover inner nodes to trace evidence chains, inspect typed edges (`supports`, `contradicts`, `enables`, `amplifies`), and zoom directly to any node.
- **Graph Filtering & Search** — filter by relationship type, isolate linked nodes or contradictions, switch exact or cumulative rounds, toggle agents, or search nodes.
- **Watch Replay & Keyboard Shortcuts** — scrub the swarm timeline event by event, jump to any round, and play at `8x` default speed (`1x`, `2x`, `4x`, `8x`). Navigate the graph with `+`/`=`, `-`, `0`, `/`, `Enter`/`Shift+Enter` (cycle matching graph nodes in search), `l`, `n`, `Esc`, and `?` (plus `r`, `Space`, and `←`/`→` in demo replay mode).
- **Thesis Deep-Dive** — trace each thesis through its convergence score, primary and supporting evidence, reaction chains, and agent vote reasoning.
- **Shareable Deep Links & Brief Export** — copy URLs that preserve active replay frames, focused nodes, open drawers, mobile tabs, and graph filters. Export executive briefs as Markdown (`.md`) or full snapshots as JSON (`.json`).
- **Collapsible Graph Q&A** — open the compact bottom dock to ask questions about any completed run. Demo mode uses BM25F + 1-hop Offline Graph RAG with clickable `T1`–`TN` thesis and `#1`–`#N` finding links; live mode uses Gemini RAG.

---

## The Experiment

Most multi-agent systems rely on a manager agent that decomposes a task, assigns subtasks, and merges outputs. That manager becomes a bottleneck, a single point of failure, and a source of framing bias before specialist agents begin researching.

Insight Swarm removes the orchestrator and coordinates agents through a **shared knowledge graph**:

- **Semantic reaction routing.** Every finding is embedded into a 768-dimensional vector. From round 2 onward, `write_finding` routes asynchronous reactions to the 2 most semantically relevant peer agents (falling back to all living peers when no match exceeds `0.45`; follow-up findings from `react_to_finding` notify living peers directly, and `post_question` targets specified or all living peers).
- **Organic cross-agent connections.** Agents link findings with typed relationships (`supports`, `contradicts`, `enables`, `amplifies`), strength scores, and explicit reasoning.
- **Multi-agent thesis evidence.** Creating a thesis requires at least 3 findings sourced from at least 2 distinct agents, enforcing synthesis across perspectives.
- **Structured disagreement.** Voting prompts and tool guidance instruct each agent to vote `challenge` on at least 30% of theses it reviews (`MIN_CHALLENGE_RATIO`). The prompt builder tracks contradiction ratios and warns agents whenever agreement becomes too uniform.
- **Graph-maturity prompts.** Early rounds push discovery and web-grounded baselines. As the graph grows, prompts shift toward cross-agent linking, tension surfacing, thesis synthesis, and final-round validation.

```mermaid
graph TD
    KG["Knowledge Graph (PostgreSQL + pgvector)"]
    A["Financial Agent"]
    B["Operational Agent"]
    C["Market Agent"]
    MQ["RabbitMQ Event Bus"]
    UI["Live Dashboard (SSE)"]

    KG --- A
    KG --- B
    KG --- C

    A -.->|"live events"| MQ
    B -.->|"live events"| MQ
    C -.->|"live events"| MQ
    MQ -.->|"SSE stream"| UI
```

---

## How It Works

### The Async Agent Loop

Each agent runs an independent round loop with no global synchronization barrier and no turn-taking. Agents process pending peer reactions, run primary research, vote on unvoted theses, and advance their own round counter as soon as they finish:

```mermaid
graph LR
    R["React to peers"] --> W["Research and write findings"]
    W --> C["Connect across agents"]
    C --> S["Synthesize theses"]
    S --> V["Vote on theses"]
    V --> A["Advance round"]
    A -.->|"next round"| R
```

Dynamic prompts inject a 30,000-character knowledge context window, semantically relevant older findings, tension diagnostics, groupthink warnings, and round recaps.

### The Knowledge Graph

Agents coordinate strictly by reading and writing shared graph entities:

| Entity | Role |
|--------|------|
| **Findings** | Evidence-backed units with title, description, confidence score, tags, source references, and 768-dim vector embedding |
| **Connections** | Typed edges between findings (`supports`, `contradicts`, `enables`, `amplifies`) with strength scores and reasoning |
| **Theses** | Multi-agent conclusions citing ≥3 findings from ≥2 distinct agents, plus risks, timing, and confidence |
| **Votes** | `support` or `challenge` ballots on theses with explicit reasoning and optional cited findings |
| **Reactions** | Asynchronous peer responses triggered by semantic similarity, optionally spawning follow-up findings |

### Anti-Groupthink & Grounding Safeguards

Without active counter-pressure, LLM agents converge rapidly. Insight Swarm enforces debate and factual grounding in tool validation and prompts:

- **Challenge guidance & voting gates** — voting prompts and tool guidance instruct agents to challenge at least 30% of theses they review (`MIN_CHALLENGE_RATIO`), while `mark_round_ready` enforces a hard gate blocking round completion until all pending reactions and unvoted theses are addressed.
- **Tension surfacing** — `find_tensions` queries pgvector for semantically close cross-agent finding pairs not yet linked by a `contradicts` edge so agents evaluate whether a conflict belongs between them.
- **Contradiction balance** — prompts flag a tension deficit below 15% contradictions and warn against forced disagreement above 50%.
- **Antithetical theses** — agents can propose a thesis that directly opposes an existing one via `contradicts_thesis_id`, bypassing deduplication.
- **Semantic deduplication** — cosine similarity gates reject same-agent near-duplicate findings (`> 0.85`), duplicate theses (`> 0.72` same-agent / `> 0.82` cross-agent), and same-agent contradictions between near-identical claims (`> 0.65`).
- **Numeric & quote grounding** — findings require confidence ≥ 15%, round 2+ dollar figures are checked for > 3× divergence from prior anchors, and theses cross-reference dollar claims and optional verbatim quotes against cited evidence.

### What Emerges

- **Finding cascades** — one agent posts an evidence-backed finding, semantic routing wakes up the top 2 relevant peers, and their reactions spawn follow-up findings and new cross-agent edges.
- **Contested theses** — one agent synthesizes a thesis, peers challenge weak assumptions with cited evidence, and an opposing antithetical thesis enters the graph alongside competing vote tallies.
- **Cross-domain synthesis** — financial unit economics, operational bottlenecks, legal exposure, and competitive dynamics combine into theses no single specialist could propose alone.
- **Structured executive summaries** — post-run analytics compute tension maps, evidence chains, disagreement scores, risk matrices, and blind spots where only one domain investigated a tag.

---

## Built-in & Custom Agents

Five due diligence specialists ship out of the box, and the engine accepts custom perspectives at runtime via the API (2 to 8 total agents per run).

| Agent ID | Label | Focus |
|----------|-------|-------|
| `financial` | Financial | Revenue models, unit economics, valuation, burn rate, cap table |
| `operational` | Operational | Scalability, tech stack, supply chain, infrastructure, processes |
| `legal` | Legal & Regulatory | Compliance, IP portfolio, litigation, data privacy, governance |
| `market` | Market & Commercial | Market sizing, competition, CAC/LTV, go-to-market, growth drivers |
| `management` | Management & Team | Leadership track record, culture, key-person risk, board |

When `selectedAgents` is omitted on `POST /api/tasks`, the server scores the prompt against domain keywords and auto-selects the most relevant specialists (minimum 2). Custom agents receive the exact same graph access, tools, and anti-groupthink gates as built-in agents.

---

## Quick Start

### Option 1: Interactive Demo Mode (No API Key or Docker)

Requires only **Node.js 22+** and **pnpm 12+**:

```bash
pnpm install
pnpm dev:demo
```

Open `http://localhost:5173` to explore the 3 recorded analyses and watch interactive replays.

### Option 2: Full Live Stack

Requires **Node.js 22+**, **pnpm 12+**, **Docker**, and a [Gemini API key](https://aistudio.google.com/apikey):

```bash
pnpm install               # Installs both backend and frontend workspace packages

cp .env.example .env
# Set GEMINI_API_KEY in .env

pnpm infra                 # Start PostgreSQL 16 (pgvector) + RabbitMQ 4
pnpm db:init               # Apply the 9-table schema (idempotent)
pnpm dev:full              # Start API (port 3000) + Frontend (port 5173)
```

Open `http://localhost:5173`, enter a research prompt, select 2–5 agents, and launch a run.

Run the offline unit and route test suite at any time (no database, broker, or API key required):

```bash
pnpm test
```

### Try the API

```bash
# Submit a task (agents auto-selected from prompt keywords if omitted)
curl -s -X POST http://localhost:3000/api/tasks \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Due diligence on Stripe IPO"}' | jq

# Stream live swarm events over SSE
curl -N http://localhost:3000/api/tasks/<id>/events

# Fetch the structured summary after completion
curl -s http://localhost:3000/api/tasks/<id>/summary | jq

# Ask a RAG follow-up question over the knowledge graph
curl -s -X POST http://localhost:3000/api/tasks/<id>/followup \
  -H 'Content-Type: application/json' \
  -d '{"question":"What are the biggest unresolved risks?"}' | jq
```

---

## Architecture

```mermaid
graph TD
    UI["React Frontend (Sigma.js + Zustand)"] -->|"HTTP + SSE"| API["Hono API Server"]
    API --> MQ["RabbitMQ (Work Queue + Event Bus)"]
    API --> PG["PostgreSQL 16 + pgvector"]
    MQ --> SR["Swarm Runner (Lifecycle Only)"]
    SR --> A1["Financial Agent"]
    SR --> A2["Operational Agent"]
    SR --> A3["Market Agent"]
    A1 --> PG
    A2 --> PG
    A3 --> PG
```

**The Swarm Runner is not an orchestrator.** It launches agents, tracks status, and handles cancellation and cleanup. It never reads findings, assigns subtasks, or merges conclusions.

For deep dives into hexagonal ports and adapters, database indexing, RabbitMQ retry queues, and dual-mode frontend state, read **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

### Stack

| Layer | Technology |
|-------|-----------|
| LLM & Embeddings | Google Gemini (`gemini-3.8-flash` default) via `@google/adk` + `@google/genai`; `gemini-embedding-001` (768-dim) |
| HTTP & SSE | Hono (`@hono/node-server`) |
| Database | PostgreSQL 16 + pgvector (9-table multi-tenant schema, HNSW vector indexes) |
| Queue & Events | RabbitMQ 4 (durable DLX retry task queue + per-task topic event bus) |
| Frontend | React 19 + Vite + Tailwind CSS 4 + Zustand + Sigma.js / Graphology |
| Language & Quality | TypeScript (strict, ESM-only), pnpm workspace, Vitest, Biome |

### Agent Tools

Every agent has the same toolset with no privileged access:

- **Knowledge** — `read_findings`, `write_finding`, `create_connection`, `read_connections`, `traverse_connections`, `find_tensions`
- **Collaboration** — `react_to_finding`, `mark_round_ready`, `post_question`, `create_thesis`, `vote_on_thesis`, `get_theses`
- **Web search** — `web_search` (enabled when `GOOGLE_SEARCH_ENABLED=true`; runs a search-only grounded sub-agent with round-adaptive per-agent budgets and real source URL resolution)

### Resilience

| Mechanism | Behavior |
|-----------|----------|
| **Hierarchical rate limiter** | Composes a global token bucket with per-agent buckets (acquired per-agent first) so no single agent starves peers |
| **Circuit breaker** | Closed / open / half-open state machine with single in-flight probe, 2-probe recovery, and exponential backoff up to 10 min |
| **DLX retry queue** | Durable RabbitMQ work queue retries failed task handoffs at 5s, 30s, and 120s before routing to `swarm.tasks.dead` |
| **Heartbeat liveness** | Agents emit heartbeats during work and backoff sleeps; peers mark agents stale after 5 minutes as `dead` and skip orphaned reactions |
| **Graceful shutdown** | `SIGTERM`/`SIGINT` drains HTTP and SSE sockets, closes the RabbitMQ task queue, cancels active tasks cleanly, and shuts down the Postgres pool |

---

## API

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/health` | Liveness check (`status` and ISO timestamp) |
| `GET` | `/api/events` | Global SSE stream pushing task list updates |
| `POST` | `/api/tasks` | Queue a new task (`prompt`, optional `selectedAgents`, optional `customAgents`) |
| `GET` | `/api/tasks` | List all tasks ordered by `startedAt` descending |
| `GET` | `/api/tasks/:id` | Full task snapshot (findings, connections, theses, agents, activity, metadata) |
| `GET` | `/api/tasks/:id/events` | Per-task SSE stream (initial snapshot, live events, polling fallback) |
| `GET` | `/api/tasks/:id/summary` | Fetch persisted structured summary (`200`, `202` generating, or `404`) |
| `POST` | `/api/tasks/:id/summary` | Trigger structured summary generation for a finished task |
| `GET` | `/api/tasks/:id/theses/:thesisId` | Thesis deep-dive with evidence findings, reaction chains, and emergence score |
| `POST` | `/api/tasks/:id/followup` | Ask a RAG follow-up question grounded in the task's knowledge graph |
| `POST` | `/api/tasks/:id/cancel` | Cancel a queued or running task |

---

## Configuration

See [`.env.example`](.env.example) for the full template. Core environment variables:

```env
# Required
GEMINI_API_KEY=your_key_here
DATABASE_URL=postgresql://insight:insight_dev_password@localhost:5432/insight_swarm
RABBITMQ_URL=amqp://guest:guest@localhost:5672

# LLM & grounding (optional, defaults shown)
GEMINI_MODEL=gemini-3.8-flash
LLM_RATE_LIMIT_RPM=60
ADK_RUN_TIMEOUT_MS=180000
GOOGLE_SEARCH_ENABLED=true
GOOGLE_SEARCH_MAX_PER_ROUND=3

# Swarm tuning (optional, defaults shown)
MAX_ROUNDS=4
MAX_FINDINGS_PER_ROUND=5
MAX_REACTIONS_PER_ROUND=8
MAX_TURNS_PER_ROUND=15
THESIS_THRESHOLD=3
MAX_THESES=8
```

For faster local iteration, run with `MAX_ROUNDS=2 MAX_TURNS_PER_ROUND=8`.

---

## Deployment

### Docker Compose (Full Stack)

```bash
cp .env.example .env
# Set GEMINI_API_KEY, POSTGRES_PASSWORD, and RABBITMQ_PASSWORD
pnpm compose:up      # Runs: docker compose up -d --build --remove-orphans
```

This builds the multi-stage image (`Dockerfile`) and launches PostgreSQL (`pgvector:pg16`), RabbitMQ 4, the compiled Node.js Hono API container (`node dist/backend/serve.js`, production dependencies only), and non-root Nginx. Nginx serves the React SPA at `http://localhost` (configurable via `WEB_PORT`) and reverse-proxies `/api/` with SSE buffering disabled. Stop the stack with `pnpm compose:down`.

### Static Demo Hosting

Build a self-contained static bundle that requires no backend, database, or `/api/*` endpoints:

```bash
pnpm build:demo      # Outputs code-split static bundle to frontend/dist
pnpm preview:demo    # Preview locally before deploying
```

Vite loads `sigma` and `graphology` inside a lazy `graph-vendor` chunk instead of eagerly preloading them at boot. Deploy `frontend/dist` to Firebase Hosting (`frontend/firebase.json`), Cloudflare Pages, Netlify, or GitHub Pages.

### Development Commands

```bash
pnpm dev:demo        # Frontend in self-contained demo/replay mode
pnpm infra           # Start local Postgres + RabbitMQ containers
pnpm db:init         # Apply schema (idempotent)
pnpm db:reset        # Wipe and re-apply schema
pnpm db:shell        # Open interactive psql shell
pnpm dev:full        # Backend (3000) + Frontend (5173)
pnpm kill-ports      # Optional helper to free local ports 3000 and 5173
pnpm compose:up      # Build and start full Docker Compose stack
pnpm compose:down    # Stop full Docker Compose stack
pnpm build:backend   # Compile backend TypeScript to dist/
pnpm test            # Offline Vitest test suite
pnpm test:coverage   # Vitest with V8 coverage report
pnpm typecheck       # Strict TypeScript checks (root + frontend)
pnpm check           # Biome lint and format check
```

---

## Documentation & Contributing

- **[Architecture Guide](docs/ARCHITECTURE.md)** — hexagonal design, emergence mechanics, PostgreSQL schema, RabbitMQ topology, resilience patterns, and dual-mode frontend architecture.
- **[Contributing Guide](CONTRIBUTING.md)** — local setup, architectural conventions, and quality gates.

---

## License

[MIT](LICENSE)
