# Architecture

Insight Swarm coordinates autonomous LLM specialists through a shared knowledge graph instead of a central orchestrator. This document covers the backend hexagonal layout, emergence mechanics, persistence and messaging topology, resilience controls, and dual-mode frontend architecture.

---

## 1. Hexagonal Architecture (Ports & Adapters)

The backend follows a strict Ports & Adapters design so domain rules and agent orchestration remain isolated from PostgreSQL, RabbitMQ, HTTP/SSE, and embedding/resilience adapters (`backend/application/` uses `@google/adk` for LLM execution while accessing all infrastructure through domain ports).

```mermaid
flowchart TD
    subgraph Shared["shared/"]
        ST["types.ts, agent-definitions.ts, constants.ts, url.ts"]
    end

    subgraph Domain["backend/domain/"]
        DE["events.ts and agents.ts"]
        DP["ports/ (KnowledgeGraphDB, SwarmEventBus, EmbeddingPort, RateLimiter, CircuitBreakerPort, Logger, SwarmConfig)"]
        DS["services/activity.ts"]
    end

    subgraph Application["backend/application/"]
        AC["container.ts (AppContainer)"]
        SR["swarm-runner.ts"]
        SA["agents/ (SwarmAgent, AdkRunner, prompt-builder, up to 13 tools)"]
        SS["summary-service.ts, summary-analytics.ts, followup-service.ts"]
    end

    subgraph Infrastructure["backend/infrastructure/"]
        BOOT["bootstrap.ts (Composition Root)"]
        HTTP["http/ (Hono server, routes, TaskRegistry)"]
        DB["db/ (PostgresKnowledgeGraph, pool, pg-schema)"]
        MQ["messaging/ (RabbitMQConnection, TaskQueue, RabbitMQEventBus)"]
        AI["ai/ (EmbeddingService)"]
        RES["resilience/ (HierarchicalRateLimiter, CircuitBreaker, logger)"]
    end

    Domain --> Shared
    Application --> Domain
    Application --> Shared
    Infrastructure --> Application
    Infrastructure --> Domain
    Infrastructure --> Shared
```

### Layer Responsibilities & Import Rules

| Layer | Location | Responsibility | Allowed Dependencies |
|-------|----------|---------------|----------------------|
| **Shared** | `shared/` | Single source of truth for domain data contracts (`Finding`, `Connection`, `InvestmentThesis`, `StructuredSummary`) and built-in/custom agent definitions | None (pure TypeScript) |
| **Domain** | `backend/domain/` | Re-exports shared types, declares `SwarmEvents` (10 domain events), defines all port interfaces | `shared/` only |
| **Application** | `backend/application/` | Orchestrates swarm lifecycle, per-agent round loops, dynamic prompts, tool validation, summaries, and RAG follow-ups | `backend/domain/`, `shared/` |
| **Infrastructure** | `backend/infrastructure/` | Concrete adapters for Hono HTTP/SSE, PostgreSQL/pgvector, RabbitMQ, Gemini embeddings, rate limiting, circuit breaking, and Zod environment validation | `backend/application/`, `backend/domain/`, `shared/` |

`backend/infrastructure/bootstrap.ts` is the composition root that instantiates concrete adapters for `AppContainer` (while `backend/infrastructure/http/` wires the Hono server, `TaskRegistry`, `TaskQueue`, and read handles). `backend/domain/` and `backend/application/` never import from `backend/infrastructure/`.

### Composite Knowledge Graph Port

`KnowledgeGraphDB` (`backend/domain/ports/knowledge-graph.ts`) composes focused sub-ports so callers depend only on what they use:

- **Data layer (`finding-store.ts`)**: `FindingStore`, `SemanticSearch`, `ConnectionGraph`
- **Collaboration (`collaboration.ts`)**: `ReactionWorkflow`, `ThesisStore`
- **Orchestration (`orchestration.ts`)**: `RoundCoordinator`, `AgentHealth`, `ActivityLog`, `SummaryPersistence`, `KnowledgeGraphCounts`

---

## 2. Emergence Mechanics

### Swarm Runner vs. Orchestrator

`startSwarmRun()` (`backend/application/swarm-runner.ts`) initializes a task's `KnowledgeGraphDB` and `SwarmEventBus` via `AppContainer`, resolves agent definitions (2–8 agents), persists `agent_meta`, and launches all `SwarmAgent` instances concurrently via `Promise.allSettled`. It never reads findings, delegates subtasks, or merges conclusions.

### Async Per-Agent Round Loop

Each `SwarmAgent` (`backend/application/agents/swarm-agent.ts`) owns an independent `currentRound` counter. There is no global lockstep barrier waiting for slower agents.

```mermaid
flowchart TD
    S["Start Round N (exit if N > MAX_ROUNDS)"] --> T{"Voted theses >= THESIS_THRESHOLD?"}
    T -->|"Yes"| SD["Final voting pass on unvoted theses, mark ready, and exit"]
    T -->|"No"| HB["Send heartbeat and check peer liveness"]
    HB --> RX{"Pending reactions?"}
    RX -->|"Yes (up to MAX_REACTIONS_PER_ROUND)"| HR["Handle reaction batch; auto-skip unaddressed items"]
    RX -->|"No"| PW["Run primary research work once per round (ADK turns)"]
    HR --> PW
    PW --> NR{"New reactions arrived?"}
    NR -->|"Yes (max 5 loops)"| HB
    NR -->|"No"| VT{"Unvoted theses remaining?"}
    VT -->|"Yes (max 3 passes)"| VP["Run focused voting pass"]
    VP --> VT
    VT -->|"No"| ADV["Advance agent round counter and emit round:advanced"]
    ADV --> S
```

Safety valves prevent infinite loops or runaway turns:

- `MAX_LOOP_ITERATIONS = 200` hard loop cap per agent
- `MAX_CONSECUTIVE_REACTION_LOOPS = 5` before skipping remaining reactions to advance
- `MAX_VOTING_PASSES = 3` before auto-marking ready
- `MAX_TURNS_PER_ROUND` (default `15`) enforced inside `AdkRunner`'s `beforeModelCallback`

### Semantic Reaction Routing

Every `write_finding` call generates a 768-dimensional embedding via `EmbeddingService` (`gemini-embedding-001` truncated via Matryoshka Representation Learning) for deduplication and vector search. In round 2 and later, the tool queries pgvector for existing findings with cosine similarity `> 0.45`, scores each peer agent by its highest match, and inserts `reactions_needed` rows for the **top 2 most semantically relevant peers** (falling back to all living peers when no match exceeds `0.45`). Targeted dispatch replaces broadcast reactions and cuts irrelevant skips.

### Shared Agent Toolset

Every agent receives the same toolset — 12 core tools plus `web_search` when enabled (up to 13 tools, `backend/application/agents/tools/`):

| Group | Tools | Notes |
|-------|-------|-------|
| **Knowledge (6)** | `read_findings`, `write_finding`, `create_connection`, `read_connections`, `traverse_connections`, `find_tensions` | Graph CRUD, multi-hop BFS traversal, and pgvector cross-agent tension discovery |
| **Collaboration (6)** | `react_to_finding`, `mark_round_ready`, `post_question`, `create_thesis`, `vote_on_thesis`, `get_theses` | Peer reactions, round readiness gating, multi-agent thesis synthesis, and voting |
| **Web Search (1)** | `web_search` | Enabled when `GOOGLE_SEARCH_ENABLED=true`. Delegates to a one-shot search-only ADK `LlmAgent` with `GOOGLE_SEARCH` grounding to avoid mixing grounding and function calls in one Gemini request. Resolves grounding redirect URLs to destination URLs and applies round-adaptive budgets (`max(1, base - 1)` in round 1, `base` in rounds 2–3, `base + 1` in round 4+). |

### Anti-Groupthink & Grounding Safeguards

| Safeguard | Constant / Rule | Enforcement Location |
|-----------|-----------------|----------------------|
| **Challenge ratio guidance** | `MIN_CHALLENGE_RATIO = 0.3` (≥ 30% challenge votes, prompt & tool guidance) | `prompt-builder.ts`, voting passes & `vote_on_thesis` tool guidance |
| **Voting & reaction gates** | Cannot call `mark_round_ready` with pending reactions or unvoted theses; cannot vote on own thesis; strips nonexistent `supporting_finding_ids` | `collaboration-tools.ts` |
| **Tension balance** | Warns when contradictions `< 15%` (`TENSION_DEFICIT_THRESHOLD`) or `> 50%` | `prompt-builder.ts` |
| **Tension discovery** | Cross-agent pairs without a `contradicts` edge (peer findings with topic cosine similarity `> 0.4`), ranked by pairwise cosine similarity | `find_tensions` + `pg-knowledge-graph.ts` |
| **Finding deduplication** | Rejects same-agent findings with cosine similarity `> 0.85` (`FINDING_DEDUP_SIM_THRESHOLD`) | `knowledge-tools.ts`, `collaboration-tools.ts` |
| **Minimum confidence** | Rejects findings below `0.15` confidence | `knowledge-tools.ts` |
| **Same-agent contradiction guard** | Blocks `contradicts` between an agent's own findings when similarity `> 0.65` | `knowledge-tools.ts` |
| **Multi-agent thesis evidence** | Requires ≥ 3 existing finding IDs from ≥ 2 distinct agents; hard cap at `MAX_THESES` (default `8`) | `collaboration-tools.ts` |
| **Thesis deduplication** | Rejects exact title matches or cosine similarity `> 0.72` (same agent) / `> 0.82` (cross-agent), unless `contradicts_thesis_id` marks an antithetical thesis | `collaboration-tools.ts` |
| **Numeric & quote grounding** | Round 2+ `write_finding` rejects dollar figures diverging `> 3×` from all same-magnitude prior anchors; `create_thesis` flags ungrounded dollar claims and unverified quotes (`< 70%` token overlap) as warnings | `knowledge-tools.ts`, `collaboration-tools.ts` |
| **Graph-maturity context** | Injects up to `30,000` chars (`MAX_CONTEXT_CHARS`) prioritizing recent rounds, semantically relevant older findings, cross-agent connections, and state-driven observations | `prompt-builder.ts` |

---

## 3. Persistence & Messaging

### PostgreSQL 16 + pgvector Multi-Tenant Schema

All task data lives in a single PostgreSQL database (`backend/infrastructure/db/pg-schema.ts`). Nine tables key all rows by `task_id` (with `ON DELETE CASCADE` foreign keys from the 8 child tables to `tasks`) so each swarm run is isolated and cleanly deletable:

| Table | Primary Key | Key Columns & Indexes |
|-------|-------------|-----------------------|
| `tasks` | `(task_id)` | `prompt`, `title`, `status`, `selected_agents` (JSONB), `agent_meta` (JSONB), `retry_count`, timestamps |
| `findings` | `(task_id, id)` | `agent_id`, `round`, `category`, `confidence`, `tags` (GIN), `references`, `parent_finding_id`, `embedding vector(768)` (HNSW cosine) |
| `connections` | `(task_id, id)` | Composite FKs to `findings(task_id, id)`, `relationship`, `strength`, `reasoning`, `created_by`, `round` |
| `reactions_needed` | `(task_id, id)` | `finding_id`, `agent_id`, `status` (`CHECK` in `pending`, `reacted`, `skipped`), `reaction` |
| `theses` | `(task_id, id)` | `title` (unique per task), `thesis`, `evidence` (JSONB), `connections_used`, `votes` (JSONB), `embedding vector(768)` (HNSW cosine) |
| `round_state` | `(task_id, round_number)` | `round_phase`, `agents_ready` (JSONB), `started_at` |
| `agent_status` | `(task_id, agent_id)` | `status`, `current_task`, `current_round`, `findings_count`, `last_heartbeat` (indexed) |
| `activity_log` | `(task_id, id)` | `agent_id`, `round`, `action`, `summary`, `created_at` |
| `task_summaries` | `(task_id)` | `summary` (JSONB), `created_at` |

The schema applies idempotently at startup (`initializeDatabase()`) and via `pnpm db:init`.

### RabbitMQ Durable Task Queue & DLX Retry

`POST /api/tasks` commits the `tasks` row in PostgreSQL before publishing the job with RabbitMQ publisher confirms, so consumers never race an uncommitted row. If publishing fails after commit, the route marks the queued task `failed` and returns `503`.

```mermaid
flowchart LR
    API["POST /api/tasks (PG commit → confirm publish)"] --> WE["swarm.tasks.exchange"]
    WE -->|"routing key: task"| WQ["swarm.tasks.work (prefetch=3)"]
    WQ -->|"handler succeeds"| ACK["ACK message"]
    WQ -->|"handler fails & retries < 3"| RE["swarm.tasks.retry-exchange"]
    RE -->|"routing key: retry"| RQ["swarm.tasks.retry (per-message TTL: 5s, 30s, 120s)"]
    RQ -->|"TTL expires (DLX)"| WE
    WQ -->|"retries exhausted"| DE["swarm.tasks.dead-exchange"]
    DE -->|"routing key: dead"| DQ["swarm.tasks.dead"]
```

The consumer handler awaits `task.promise` before acknowledging the delivery. Combined with `TASK_QUEUE_PREFETCH` (default `3`), channel prefetch bounds concurrent swarm executions naturally without an external lock, and unacked deliveries recover if the worker process crashes.

### Per-Task Event Bus & SSE Fan-Out

Each active task creates a non-durable, auto-delete RabbitMQ topic exchange named `swarm.<taskId>` (`backend/infrastructure/messaging/event-bus.ts`). Subscribers bind exclusive auto-delete queues and receive the 10 typed `SwarmEvents`:

- `finding:created`, `connection:created`, `reaction:completed`
- `thesis:created`, `thesis:voted`
- `round:advanced`, `agent:status`, `agent:died`
- `activity:logged`, `agents:planned`

Two SSE endpoints expose live state to the browser:

- `GET /api/events` streams task list snapshots whenever `TaskRegistry` emits `task:changed`, with 15-second heartbeats.
- `GET /api/tasks/:id/events` subscribes to `swarm.<taskId>` before loading and sending the initial DB `snapshot` (buffering events emitted during snapshot loading and flushing them in order so no events are lost). It streams live `SwarmEvents` and emits `task:completed`, `task:cancelled`, or `task:failed` on termination. If the RabbitMQ event bus is closed on connect or closes mid-stream while the task is still running, the route automatically falls back to 2-second change-detected snapshot polling (`streamViaPolling`, which queries entity counts and pushes a full snapshot whenever counts change). On task completion, the runner waits `EVENT_BUS_CLOSE_DELAY_MS` (3 seconds) before tearing down the exchange so final SSE frames flush.

`RabbitMQConnection` (`backend/infrastructure/messaging/connection.ts`) manages connection and channel recovery with exponential backoff and invokes `onRecovered` callbacks to re-bind consumers automatically.

---

## 4. Resilience & Operations

### Hierarchical Token-Bucket Rate Limiter

`HierarchicalRateLimiter` (`backend/infrastructure/resilience/rate-limiter.ts`) protects Gemini quotas across concurrent agents and runs:

- Combines a global token bucket (`LLM_RATE_LIMIT_RPM`, default `60`) with per-agent buckets sized to `max(ceil((globalRpm / agentCount) * 1.5), 5)`.
- Acquires the per-agent bucket **before** the global bucket so a throttled agent cannot hold or drain global tokens while waiting.
- Enforces strict FIFO queueing, suppresses refills during `backoffMs()` / `backoffAgent()` windows after HTTP 429s, and evicts idle per-agent buckets after 10 minutes.

### Circuit Breaker

`CircuitBreaker` (`backend/infrastructure/resilience/circuit-breaker.ts`) guards Gemini LLM and search calls against cascading outages:

```mermaid
flowchart LR
    C["Closed"] -->|"failures >= 5"| O["Open"]
    O -->|"reset timeout elapsed (60s * 2^(n-1), cap 10m)"| HO["Half-Open (single probe)"]
    HO -->|"probe fails (backoff increases)"| O
    HO -->|"2 consecutive probe successes"| C
```

- While `half-open`, a single in-flight probe lock rejects concurrent requests with `CircuitOpenError` so waiting agents sleep rather than stampeding a recovering API.
- Concurrent failures arriving while already `open` are ignored so a burst cannot immediately push backoff to the 10-minute cap (`MAX_RESET_TIMEOUT_MS = 600_000`).

### ADK Retries, Timeouts & Heartbeat Liveness

- `AdkRunner` wraps each ADK session in `ADK_RUN_TIMEOUT_MS` (default 180s), allowing up to `8` attempts on `429` / `RESOURCE_EXHAUSTED` and `3` attempts on thrown errors or retryable stream errors (`500`, `503`, `INTERNAL`, `MALFORMED_FUNCTION_CALL`, `UNKNOWN_ERROR`) with exponential backoff (base capped at 30s, plus up to 30% jitter). Non-infrastructure model stream errors such as `MALFORMED_FUNCTION_CALL` do not trip a closed circuit breaker.
- Both `web_search` and `adkGenerate` inspect ADK event `errorCode` payloads before recording circuit breaker success or failure, and `EmbeddingService` applies a 15-second `AbortSignal.timeout` alongside optional rate-limiter and circuit-breaker hooks.
- During retry backoffs and `CircuitOpenError` waits, `sleepWithHeartbeat()` refreshes the agent's DB heartbeat every 15 seconds and wakes immediately on `AbortSignal` / agent cancellation so healthy rate-limited agents are never falsely flagged dead and shutdown exits promptly.
- Peers inspect `agent_status.last_heartbeat` each round; any peer stale beyond `STALE_HEARTBEAT_MS` (5 minutes) is marked `dead`, emitted via `agent:died`, and all its pending reactions are skipped so remaining specialists finish cleanly.

### Crash Recovery & Graceful Shutdown

- On server boot, `TaskRegistry.initialize()` transitions any tasks left in `running` from a previous crash to `failed`.
- `backend/serve.ts` handles `SIGTERM`, `SIGINT`, and `uncaughtException` idempotently: closes idle HTTP connections, drains active requests up to 2 seconds before severing long-lived SSE sockets, closes `TaskQueue` first so no queued delivery starts mid-shutdown, cancels live tasks via `cancelSwarmTask()`, and shuts down the PostgreSQL connection pool.

---

## 5. Frontend Dual-Mode Architecture

The React 19 frontend (`frontend/`) runs in two modes backed by the same UI components, graph renderer, and state reducer:

```mermaid
flowchart LR
    subgraph LiveMode["Live Mode (default)"]
        REST["REST API (/api/tasks, /summary, /followup)"]
        SSE["EventSource (/api/events and /api/tasks/:id/events)"]
    end

    subgraph DemoMode["Static Demo / Replay Mode (VITE_DEMO_MODE=true)"]
        DATA["Bundled 5-Agent Recorded Datasets (OpenAI, SpaceX, Stripe)"]
        REPLAY["Client Replay Controller (Timeline Scrubber + Speed)"]
        LOCAL["Client Backtracking & Offline Graph Q&A"]
    end

    RED["Shared sseReducer & Zustand Store"]
    UI["Sigma.js Knowledge Graph, Activity Log, Summary, Thesis Deep-Dive, Q&A"]

    REST --> RED
    SSE --> RED
    DATA --> REPLAY
    REPLAY --> RED
    DATA --> LOCAL
    LOCAL --> UI
    RED --> UI
```

### Live API + SSE Mode

- `useTaskListSSE` subscribes to `/api/events` to keep the sidebar synchronized without polling.
- `useTaskSSE` subscribes to `/api/tasks/:id/events`, applies events through `sseReducer`, and reconnects with exponential backoff (`1s`, `2s`, `4s`, `8s`, `16s`, `30s`) with ±25% jitter up to `12` attempts via `useEventSourceReconnect` (shared with `useTaskListSSE`).
- `data-source.ts` acts as the single client seam for task creation, cancellation, snapshots, summaries, thesis detail, and follow-up Q&A.
- `useAppStore` (Zustand) manages task selection, deep-link URL sync, graph filters, focused nodes, overlays, navigation history, and summary-to-graph highlighting.

### Standalone Static Demo & Replay Mode

When built with `VITE_DEMO_MODE=true` (`pnpm dev:demo` or `pnpm build:demo`), or built for production with an empty `VITE_API_URL` (unless `VITE_DEMO_MODE=false` is set for same-origin proxied deployments), the frontend runs without a backend:

- **Shared Reducer Replay** — `useReplayController` feeds recorded chronological events into the same `sseReducer` used for live SSE streams. It supports play/pause, milestone stepping, round jumping, speed controls, and paused deep-link frame restoration (`?mode=replay&round=3` or `?mode=replay&step=120`).
- **Client-Side Thesis Backtracking** — `computeThesisDetail` builds evidence findings, reaction chains, connections, and convergence scores from the loaded snapshot, matching `GET /api/tasks/:id/theses/:thesisId`.
- **BM25F + 1-Hop Offline Graph RAG** — `offline-followup.ts` ranks findings, connections, theses, and summary sections using BM25F multi-field scoring and expands top matches across 1-hop graph neighbors. It routes intent queries (tensions, risks, thesis comparison, agent stances) and surfaces clickable `T1`–`TN` thesis and `#1`–`#N` finding links inside the collapsible `FollowupChat` dock.
- **Zero `/api/*` Footprint** — Vite constant-folds `IS_DEMO_MODE` and tree-shakes all live API client code out of static demo assets.

### Emergence Analytics, Deep Links & Export

- **Emergence & Tension Analytics (`emergence-analytics.ts`, `EmergencePanel.tsx`)** — computes cross-agent link share, challenge vote ratio against the 30% minimum rule, and contradiction ratio against the 15–50% target band. It also builds round-by-round graph maturity, a Thesis × Agent vote matrix, ranked contested theses, and ranked contradictions while resolving raw finding UUIDs to `#N` finding indices.
- **Shareable URL Deep Links (`router.ts`, `store.ts`)** — serializes and restores sanitized query state for replay frames (`mode`, `round`, `step`, `speed`), overlays (`thesis`, `finding`, `agent`), focused nodes (`focus`), mobile pane (`tab`), and active filters (`rel`, `linked`, `r`, `rm`, `hide`, `q`).
- **Executive Brief & JSON Export (`export-brief.ts`)** — downloads self-contained Markdown executive briefs (verdict, emergence telemetry, evidence chains, vote matrix, contradictions, risks, next steps, blind spots, and sources) or full schema-versioned JSON snapshots on demand.

### Sigma.js Knowledge Graph Pipeline

`frontend/src/components/graph/` renders the swarm graph on WebGL via Sigma.js 3 and Graphology:

1. **Graph construction (`graphBuilder.ts`)** — maps findings to agent-colored circles sized proportionally by confidence, theses to custom diamond nodes (`diamondNodeProgram.ts`) sized by confidence and highlighted at ≥ 3-agent convergence, and relationships/evidence to weighted directed edges.
2. **Non-overlapping deterministic layout** — seeds thesis nodes evenly around a circle via a deterministic Mulberry32 PRNG, clusters evidence near linked theses, runs ForceAtlas2 (`linLogMode` with Barnes-Hut), scales outward, and runs separation passes to eliminate node and label overlap. Precomputed pinned positions anchor replay frames without viewport jitter.
3. **Evidence-chain inspection** — supports stable labels, inner-node hover tracing across connected evidence chains, hover edge inspection, a visual legend, camera zoom-to-node focus, exact or cumulative round filters, relationship toggles, agent visibility pills, node search, and keyboard shortcuts (`?`).

### Code-Split Vite Bundle Architecture

`frontend/vite.config.ts` and `React.lazy` separate boot-critical UI from heavy graph and secondary views:

- **Initial boot chunks** — `dist/index.html` preloads only the app entry chunk (`index`) and `react-vendor` (`react`, `react-dom`, `scheduler`, `zustand`).
- **Lazy graph bundle** — `KnowledgeGraph` and dynamic `graphBuilder` imports isolate `sigma`, `graphology`, and `graphology-layout-forceatlas2` into an async `graph-vendor` chunk omitted from initial `<link rel="modulepreload">` tags.
- **On-demand panels & tools** — `ReplayControlsBar`, `FollowupChat`, `AgentDetail`, `ThesisDetailView`, `FindingDetail`, `KeyboardShortcutsModal`, and `export-brief` load lazily only when needed.

### Reverse Proxy vs. Static Deployment

- **Full stack (`docker-compose.yml` + `Dockerfile` + `nginx/default.conf`)** — Stage 3 compiles the backend (`pnpm build:backend`), prunes devDependencies (`pnpm prune --prod`), and runs `node dist/backend/serve.js` as non-root `node`. Stage 4 runs non-root `nginxinc/nginx-unprivileged:alpine` on port `8080` (mapped to `${WEB_PORT:-80}`), waits for `api` health before starting, hides server tokens (`server_tokens off`), serves `/index.html` with `Cache-Control: no-cache`, caches Vite hashed `/assets/` immutably, and reverse-proxies `^~ /api/` to `http://api:3000` with `proxy_buffering off`, `X-Accel-Buffering: no`, and `3600s` timeouts for SSE streams.
- **Static demo (`pnpm build:demo`)** — emits a pure static bundle to `frontend/dist` deployable to Firebase Hosting (`frontend/firebase.json`) or any CDN with SPA fallback rewrites.
