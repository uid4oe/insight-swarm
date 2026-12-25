import { describe, expect, it } from "vitest";
import { applyRecordedEvent, initialSSEState, parseSSEEventToAction, SSE_EVENT_NAMES, sseReducer } from "./sse-reducer";
import type { Connection, Finding, InvestmentThesis } from "./types";

function makeFinding(overrides: Partial<Finding> = {}): Finding {
	return {
		id: "f-1",
		agent_id: "financial",
		round: 1,
		category: "valuation",
		title: "Revenue acceleration",
		description: "Annualized revenue grew rapidly.",
		confidence: 0.85,
		tags: ["revenue"],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-14T17:35:30.000Z",
		...overrides,
	};
}

function makeConnection(overrides: Partial<Connection> = {}): Connection {
	return {
		id: "c-1",
		from_finding_id: "f-1",
		to_finding_id: "f-2",
		relationship: "supports",
		strength: 0.8,
		reasoning: "Directly reinforces growth projection",
		created_by: "market",
		round: 2,
		created_at: "2026-03-14T17:36:30.000Z",
		...overrides,
	};
}

function makeThesis(overrides: Partial<InvestmentThesis> = {}): InvestmentThesis {
	return {
		id: "t-1",
		title: "High growth with regulatory overhang",
		thesis: "Strong fundamentals offset by antitrust scrutiny.",
		evidence: [{ finding_id: "f-1", reasoning: "Core growth driver", relevance: "primary" }],
		connections_used: ["c-1"],
		confidence: 0.78,
		market_size: "$100B",
		timing: "12-18 months",
		risks: ["Antitrust review"],
		votes: [],
		status: "proposed",
		created_by: "financial",
		created_at: "2026-03-14T17:40:00.000Z",
		...overrides,
	};
}

describe("sseReducer", () => {
	it("loads snapshot and deduplicates findings, connections, and theses by id", () => {
		const f1 = makeFinding({ id: "f-1", title: "Original" });
		const f1Updated = makeFinding({ id: "f-1", title: "Updated" });
		const c1 = makeConnection({ id: "c-1" });
		const t1 = makeThesis({ id: "t-1" });

		const state = sseReducer(initialSSEState, {
			type: "snapshot",
			payload: {
				roundState: {
					round_number: 1,
					round_phase: "active",
					agents_ready: [],
					started_at: "2026-03-14T17:35:00.000Z",
				},
				agents: [
					{
						agent_id: "financial",
						status: "thinking",
						current_task: "Round 1",
						current_round: 1,
						findings_count: 1,
						last_heartbeat: "2026-03-14T17:35:00.000Z",
					},
				],
				findings: [f1, f1Updated],
				connections: [c1, c1],
				theses: [t1, t1],
				activity: [],
				status: "running",
			},
		});

		expect(state.findings).toHaveLength(1);
		expect(state.findings[0].title).toBe("Updated");
		expect(state.connections).toHaveLength(1);
		expect(state.theses).toHaveLength(1);
	});

	it("deduplicates finding:created, connection:created, and thesis:created by id", () => {
		let state = sseReducer(initialSSEState, {
			type: "agent:status",
			payload: { agent_id: "financial", status: "writing" },
		});
		const f1 = makeFinding({ id: "f-1", title: "Draft" });
		const f1Revised = makeFinding({ id: "f-1", title: "Revised" });
		state = sseReducer(state, { type: "finding:created", payload: f1 });
		state = sseReducer(state, { type: "finding:created", payload: f1Revised });

		expect(state.findings).toHaveLength(1);
		expect(state.findings[0].title).toBe("Revised");
		expect(state.agents.find((a) => a.agent_id === "financial")?.findings_count).toBe(1);

		const c1 = makeConnection({ id: "c-1", strength: 0.6 });
		const c1Updated = makeConnection({ id: "c-1", strength: 0.9 });
		state = sseReducer(state, { type: "connection:created", payload: c1 });
		state = sseReducer(state, { type: "connection:created", payload: c1Updated });
		expect(state.connections).toHaveLength(1);
		expect(state.connections[0].strength).toBe(0.9);

		const t1 = makeThesis({ id: "t-1", confidence: 0.7 });
		const t1Dup = makeThesis({ id: "t-1", confidence: 0.82 });
		state = sseReducer(state, { type: "thesis:created", payload: t1 });
		state = sseReducer(state, { type: "thesis:created", payload: t1Dup });
		expect(state.theses).toHaveLength(1);
		expect(state.theses[0].confidence).toBe(0.82);
	});

	it("handles thesis:voted, round:advanced, activity 120-item cap, and terminal statuses", () => {
		const votedThesis = makeThesis({
			id: "t-1",
			votes: [{ agent_id: "legal", vote: "challenge", reasoning: "Pending lawsuits" }],
		});

		let state = sseReducer(initialSSEState, { type: "thesis:created", payload: makeThesis({ id: "t-1" }) });
		state = sseReducer(state, { type: "thesis:voted", payload: votedThesis });
		state = sseReducer(state, {
			type: "round:advanced",
			payload: { from: 1, to: 2, agent_id: "legal" },
		});

		expect(state.theses[0].votes).toHaveLength(1);
		expect(state.theses[0].votes[0].vote).toBe("challenge");
		expect(state.roundState?.round_number).toBe(2);

		for (let i = 1; i <= 130; i++) {
			state = sseReducer(state, {
				type: "activity:logged",
				payload: {
					id: i,
					agent_id: "financial",
					round: 1,
					action: "search",
					summary: `Event ${i}`,
					created_at: "2026-03-14T17:35:00.000Z",
				},
			});
		}
		expect(state.activity).toHaveLength(120);
		expect(state.activity[0].id).toBe(130);
		expect(state.activity[119].id).toBe(11);

		// Duplicate positive activity ID is ignored
		const beforeDup = state.activity;
		state = sseReducer(state, {
			type: "activity:logged",
			payload: {
				id: 130,
				agent_id: "financial",
				round: 1,
				action: "search",
				summary: "Duplicate",
				created_at: "2026-03-14T17:35:00.000Z",
			},
		});
		expect(state.activity).toBe(beforeDup);

		const cancelled = sseReducer(state, { type: "task:cancelled" });
		expect(cancelled.status).toBe("cancelled");

		const completed = sseReducer(state, { type: "task:completed" });
		expect(completed.status).toBe("completed");
	});

	it("applies recorded JSONL events and ignores heartbeats", () => {
		const f1 = makeFinding({ id: "f-rec" });
		let state = applyRecordedEvent(initialSSEState, { t: 100, event: "heartbeat", data: "" }, 0);
		expect(state).toBe(initialSSEState);

		state = applyRecordedEvent(state, { t: 200, event: "finding:created", data: { finding: f1 } }, 1);
		state = applyRecordedEvent(state, { t: 300, event: "task:completed", data: { taskId: "demo" } }, 2);

		expect(state.findings).toHaveLength(1);
		expect(state.findings[0].id).toBe("f-rec");
		expect(state.status).toBe("completed");
	});

	it("ignores finding:created and snapshot findings with category 'question' without incrementing agent counts", () => {
		let state = sseReducer(initialSSEState, {
			type: "agent:status",
			payload: { agent_id: "management", status: "writing" },
		});
		const questionFinding = makeFinding({
			id: "q-1",
			agent_id: "management",
			category: "question",
			title: "Question: How do layoffs impact morale?",
			confidence: 0,
		});
		state = sseReducer(state, { type: "finding:created", payload: questionFinding });
		expect(state.findings).toHaveLength(0);
		expect(state.agents.find((a) => a.agent_id === "management")?.findings_count).toBe(0);

		const recorded = applyRecordedEvent(
			state,
			{ t: 500, event: "finding:created", data: { finding: questionFinding } },
			5,
		);
		expect(recorded.findings).toHaveLength(0);
		expect(recorded.agents.find((a) => a.agent_id === "management")?.findings_count).toBe(0);

		const fromSnapshot = sseReducer(initialSSEState, {
			type: "snapshot",
			payload: {
				roundState: null,
				agents: [],
				findings: [makeFinding({ id: "f-real" }), questionFinding],
				connections: [],
				theses: [],
				activity: [],
				status: "running",
			},
		});
		expect(fromSnapshot.findings.map((f) => f.id)).toEqual(["f-real"]);
	});

	it("parses both live enveloped and bare recorded SSE events via parseSSEEventToAction", () => {
		const f1 = makeFinding({ id: "f-live" });
		const c1 = makeConnection({ id: "c-live" });
		const t1 = makeThesis({ id: "t-live" });

		// Enveloped (live SSE) and bare (recorded) payloads both parse identically
		expect(parseSSEEventToAction("finding:created", { finding: f1 })).toEqual({
			type: "finding:created",
			payload: f1,
		});
		expect(parseSSEEventToAction("finding:created", f1)).toEqual({
			type: "finding:created",
			payload: f1,
		});
		expect(parseSSEEventToAction("connection:created", { connection: c1 })).toEqual({
			type: "connection:created",
			payload: c1,
		});
		expect(parseSSEEventToAction("connection:created", c1)).toEqual({
			type: "connection:created",
			payload: c1,
		});
		expect(parseSSEEventToAction("thesis:created", { thesis: t1 })).toEqual({
			type: "thesis:created",
			payload: t1,
		});
		expect(parseSSEEventToAction("thesis:created", t1)).toEqual({
			type: "thesis:created",
			payload: t1,
		});
		expect(parseSSEEventToAction("thesis:voted", { thesis: t1 })).toEqual({
			type: "thesis:voted",
			payload: t1,
		});
		expect(parseSSEEventToAction("thesis:voted", t1)).toEqual({
			type: "thesis:voted",
			payload: t1,
		});

		// Agent, round, activity, and agents:planned events
		expect(parseSSEEventToAction("agent:status", { agent_id: "legal", status: "thinking", task: "Reviewing" })).toEqual(
			{
				type: "agent:status",
				payload: { agent_id: "legal", status: "thinking", task: "Reviewing" },
			},
		);
		expect(parseSSEEventToAction("agent:died", { agent_id: "legal" })).toEqual({
			type: "agent:died",
			payload: { agent_id: "legal" },
		});
		expect(parseSSEEventToAction("round:advanced", { to: 3, agent_id: "financial" })).toEqual({
			type: "round:advanced",
			payload: { from: 2, to: 3, agent_id: "financial" },
		});
		expect(
			parseSSEEventToAction(
				"activity:logged",
				{
					agent_id: "financial",
					round: 2,
					action: "search",
					summary: "SEC 10-K",
					created_at: "2026-03-14T17:35:00.000Z",
				},
				4,
			),
		).toEqual({
			type: "activity:logged",
			payload: {
				id: -5,
				agent_id: "financial",
				round: 2,
				action: "search",
				summary: "SEC 10-K",
				created_at: "2026-03-14T17:35:00.000Z",
			},
		});
		expect(parseSSEEventToAction("agents:planned", { agents: [] })).toEqual({
			type: "agents:planned",
			payload: { agents: [] },
		});

		// Lifecycle events work with empty or object payloads
		for (const lifecycleEvent of [
			"task:queued",
			"task:started",
			"task:completed",
			"task:failed",
			"task:cancelled",
		] as const) {
			expect(SSE_EVENT_NAMES).toContain(lifecycleEvent);
			expect(parseSSEEventToAction(lifecycleEvent, null)).toEqual({ type: lifecycleEvent });
			expect(parseSSEEventToAction(lifecycleEvent, { taskId: "t-1" })).toEqual({ type: lifecycleEvent });
		}

		// Malformed or unknown events return null safely
		expect(parseSSEEventToAction("snapshot", null)).toBeNull();
		expect(parseSSEEventToAction("agent:status", { agent_id: "legal" })).toBeNull();
		expect(parseSSEEventToAction("round:advanced", { from: 1 })).toBeNull();
		expect(parseSSEEventToAction("agents:planned", { agents: "invalid" })).toBeNull();
		expect(parseSSEEventToAction("heartbeat", "")).toBeNull();
		expect(parseSSEEventToAction("reaction:completed", { reaction: { id: "r-1" } })).toBeNull();
	});
});
