// ── Shared SSE State Reducer ─────────────────────────────────────────────────
// Used by both live SSE (useTaskSSE) and recorded replay (useReplayController).

import type {
	ActivityEntry,
	AgentId,
	AgentMeta,
	AgentStatus,
	AgentStatusType,
	Connection,
	Finding,
	InvestmentThesis,
	RoundState,
	TaskStatus,
} from "./types";

const MAX_ACTIVITY_ENTRIES = 120;

export const SSE_EVENT_NAMES = [
	"snapshot",
	"finding:created",
	"connection:created",
	"thesis:created",
	"thesis:voted",
	"agent:status",
	"agent:died",
	"round:advanced",
	"activity:logged",
	"agents:planned",
	"task:queued",
	"task:started",
	"task:completed",
	"task:failed",
	"task:cancelled",
] as const;

export type SSEEventName = (typeof SSE_EVENT_NAMES)[number];

export interface SSEState {
	roundState: RoundState | null;
	agents: AgentStatus[];
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	activity: ActivityEntry[];
	agentMeta: AgentMeta[];
	status: TaskStatus;
}

export interface SnapshotPayload {
	roundState: RoundState | null;
	agents: AgentStatus[];
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	activity: ActivityEntry[];
	agentMeta?: AgentMeta[];
	status: TaskStatus;
}

export type SSEAction =
	| { type: "snapshot"; payload: SnapshotPayload }
	| { type: "reset" }
	| { type: "finding:created"; payload: Finding }
	| { type: "connection:created"; payload: Connection }
	| { type: "thesis:created"; payload: InvestmentThesis }
	| { type: "thesis:voted"; payload: InvestmentThesis }
	| { type: "agent:status"; payload: { agent_id: AgentId; status: AgentStatusType; task?: string } }
	| { type: "agent:died"; payload: { agent_id: AgentId } }
	| { type: "round:advanced"; payload: { from: number; to: number; agent_id?: string } }
	| { type: "activity:logged"; payload: ActivityEntry }
	| { type: "agents:planned"; payload: { agents: AgentMeta[] } }
	| { type: "task:queued" }
	| { type: "task:started" }
	| { type: "task:completed" }
	| { type: "task:failed" }
	| { type: "task:cancelled" };

export interface RecordedSSEEvent {
	t: number;
	event: string;
	data: unknown;
}

export const initialSSEState: SSEState = {
	roundState: null,
	agents: [],
	findings: [],
	connections: [],
	theses: [],
	activity: [],
	agentMeta: [],
	status: "running",
};

function upsertById<T extends { id: string }>(items: T[], item: T): T[] {
	const index = items.findIndex((existing) => existing.id === item.id);
	if (index === -1) return [...items, item];
	const next = items.slice();
	next[index] = item;
	return next;
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
	const seen = new Map<string, T>();
	for (const item of items) {
		seen.set(item.id, item);
	}
	return [...seen.values()];
}

export function sseReducer(state: SSEState, action: SSEAction): SSEState {
	switch (action.type) {
		case "snapshot":
			return {
				roundState: action.payload.roundState ?? null,
				agents: action.payload.agents ?? [],
				findings: dedupeById((action.payload.findings ?? []).filter((f) => f.category !== "question")),
				connections: dedupeById(action.payload.connections ?? []),
				theses: dedupeById(action.payload.theses ?? []),
				activity: action.payload.activity ?? [],
				agentMeta: action.payload.agentMeta ?? [],
				status: action.payload.status ?? "running",
			};
		case "reset":
			return initialSSEState;
		case "finding:created": {
			if (action.payload.category === "question") return state;
			const index = state.findings.findIndex((f) => f.id === action.payload.id);
			let findings: Finding[];
			if (index === -1) {
				findings = [...state.findings, action.payload];
			} else {
				findings = state.findings.slice();
				findings[index] = action.payload;
			}
			const agents =
				index === -1
					? state.agents.map((a) =>
							a.agent_id === action.payload.agent_id ? { ...a, findings_count: a.findings_count + 1 } : a,
						)
					: state.agents;
			return { ...state, findings, agents };
		}
		case "connection:created":
			return {
				...state,
				connections: upsertById(state.connections, action.payload),
			};
		case "thesis:created":
		case "thesis:voted":
			return {
				...state,
				theses: upsertById(state.theses, action.payload),
			};
		case "agent:status": {
			const { agent_id, status, task } = action.payload;
			const existing = state.agents.find((a) => a.agent_id === agent_id);
			const updated: AgentStatus = existing
				? { ...existing, status, current_task: task ?? null }
				: {
						agent_id,
						status,
						current_task: task ?? null,
						current_round: 1,
						findings_count: 0,
						last_heartbeat: new Date().toISOString(),
					};
			return {
				...state,
				agents: existing
					? state.agents.map((a) => (a.agent_id === agent_id ? updated : a))
					: [...state.agents, updated],
			};
		}
		case "agent:died": {
			const { agent_id } = action.payload;
			return {
				...state,
				agents: state.agents.map((a) => (a.agent_id === agent_id ? { ...a, status: "dead" as AgentStatusType } : a)),
			};
		}
		case "round:advanced": {
			const prev = state.roundState;
			const newRound = action.payload.to;
			const advancedAgentId = action.payload.agent_id;
			const updatedAgents = advancedAgentId
				? state.agents.map((a) => (a.agent_id === advancedAgentId ? { ...a, current_round: newRound } : a))
				: state.agents.map((a) => (a.status === "dead" ? a : { ...a, current_round: newRound }));
			const maxRound = Math.max(newRound, prev?.round_number ?? 1);
			return {
				...state,
				agents: updatedAgents,
				roundState: prev
					? {
							...prev,
							round_number: maxRound,
							round_phase: "active",
							agents_ready: [],
						}
					: {
							round_number: maxRound,
							round_phase: "active",
							agents_ready: [],
							started_at: new Date().toISOString(),
						},
			};
		}
		case "activity:logged": {
			const entry = action.payload;
			if (entry.id > 0 && state.activity.some((a) => a.id === entry.id)) {
				return state;
			}
			const keepCount = Math.min(state.activity.length, MAX_ACTIVITY_ENTRIES - 1);
			const activity = new Array<ActivityEntry>(keepCount + 1);
			activity[0] = entry;
			for (let i = 0; i < keepCount; i++) {
				activity[i + 1] = state.activity[i];
			}
			return { ...state, activity };
		}
		case "agents:planned":
			return { ...state, agentMeta: action.payload.agents };
		case "task:queued":
			return { ...state, status: "queued" };
		case "task:started":
			return { ...state, status: "running" };
		case "task:completed":
			return { ...state, status: "completed" };
		case "task:failed":
			return { ...state, status: "failed" };
		case "task:cancelled":
			return { ...state, status: "cancelled" };
		default:
			return state;
	}
}

function unwrapEntity<T extends { id: string }>(record: Record<string, unknown> | null, key: string): T | undefined {
	if (!record) return undefined;
	const nested = record[key];
	const candidate = nested !== null && typeof nested === "object" ? nested : record;
	return typeof (candidate as { id?: unknown }).id === "string" ? (candidate as T) : undefined;
}

/** Parse a raw SSE event payload (live EventSource or recorded JSONL) into a typed SSEAction. */
export function parseSSEEventToAction(eventName: string, data: unknown, sequenceIndex = 0): SSEAction | null {
	const record = data !== null && typeof data === "object" ? (data as Record<string, unknown>) : null;
	switch (eventName) {
		case "snapshot":
			return record ? { type: "snapshot", payload: record as unknown as SnapshotPayload } : null;
		case "finding:created": {
			const finding = unwrapEntity<Finding>(record, "finding");
			if (!finding || finding.category === "question") return null;
			return { type: "finding:created", payload: finding };
		}
		case "connection:created": {
			const connection = unwrapEntity<Connection>(record, "connection");
			return connection ? { type: "connection:created", payload: connection } : null;
		}
		case "thesis:created": {
			const thesis = unwrapEntity<InvestmentThesis>(record, "thesis");
			return thesis ? { type: "thesis:created", payload: thesis } : null;
		}
		case "thesis:voted": {
			const thesis = unwrapEntity<InvestmentThesis>(record, "thesis");
			return thesis ? { type: "thesis:voted", payload: thesis } : null;
		}
		case "agent:status": {
			if (!record || typeof record.agent_id !== "string" || typeof record.status !== "string") return null;
			return {
				type: "agent:status",
				payload: {
					agent_id: record.agent_id,
					status: record.status as AgentStatusType,
					task: typeof record.task === "string" ? record.task : undefined,
				},
			};
		}
		case "agent:died": {
			if (!record || typeof record.agent_id !== "string") return null;
			return { type: "agent:died", payload: { agent_id: record.agent_id } };
		}
		case "round:advanced": {
			if (!record || typeof record.to !== "number") return null;
			return {
				type: "round:advanced",
				payload: {
					from: typeof record.from === "number" ? record.from : record.to - 1,
					to: record.to,
					agent_id: typeof record.agent_id === "string" ? record.agent_id : undefined,
				},
			};
		}
		case "activity:logged": {
			if (!record || typeof record.agent_id !== "string") return null;
			const rawId = typeof record.id === "number" ? record.id : -(sequenceIndex + 1);
			return {
				type: "activity:logged",
				payload: {
					id: rawId,
					agent_id: record.agent_id,
					round: typeof record.round === "number" ? record.round : 1,
					action: typeof record.action === "string" ? record.action : "activity",
					summary: typeof record.summary === "string" ? record.summary : "",
					created_at: typeof record.created_at === "string" ? record.created_at : new Date().toISOString(),
				},
			};
		}
		case "agents:planned": {
			const agents = record?.agents as AgentMeta[] | undefined;
			return Array.isArray(agents) ? { type: "agents:planned", payload: { agents } } : null;
		}
		case "task:queued":
			return { type: "task:queued" };
		case "task:started":
			return { type: "task:started" };
		case "task:completed":
			return { type: "task:completed" };
		case "task:failed":
			return { type: "task:failed" };
		case "task:cancelled":
			return { type: "task:cancelled" };
		default:
			return null;
	}
}

/** Apply a single recorded SSE event from sse-events.jsonl onto an SSEState. */
export function applyRecordedEvent(state: SSEState, event: RecordedSSEEvent, sequenceIndex = 0): SSEState {
	const action = parseSSEEventToAction(event.event, event.data, sequenceIndex);
	return action ? sseReducer(state, action) : state;
}
