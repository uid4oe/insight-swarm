import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThesisGraphState } from "./compute-thesis-detail";
import type { Finding, InvestmentThesis, StructuredSummary, TaskState, TaskSummary, ThesisDetail } from "./types";

const mockApi = {
	cancelTask: vi.fn(),
	createTask: vi.fn(),
	askFollowup: vi.fn(),
	fetchTaskState: vi.fn(),
	fetchTaskSummary: vi.fn(),
	fetchTasks: vi.fn(),
	fetchThesisDetail: vi.fn(),
	requestTaskSummary: vi.fn(),
};

const mockLoadDemoSnapshot = vi.fn();
const mockLoadDemoSummary = vi.fn();
const mockLoadDemoTaskSummaries = vi.fn();

vi.mock("./api", () => ({
	cancelTask: (...args: unknown[]) => mockApi.cancelTask(...args),
	createTask: (...args: unknown[]) => mockApi.createTask(...args),
	askFollowup: (...args: unknown[]) => mockApi.askFollowup(...args),
	fetchTaskState: (...args: unknown[]) => mockApi.fetchTaskState(...args),
	fetchTaskSummary: (...args: unknown[]) => mockApi.fetchTaskSummary(...args),
	fetchTasks: (...args: unknown[]) => mockApi.fetchTasks(...args),
	fetchThesisDetail: (...args: unknown[]) => mockApi.fetchThesisDetail(...args),
	requestTaskSummary: (...args: unknown[]) => mockApi.requestTaskSummary(...args),
}));

vi.mock("./demo-source", () => ({
	loadDemoSnapshot: (...args: unknown[]) => mockLoadDemoSnapshot(...args),
	loadDemoSummary: (...args: unknown[]) => mockLoadDemoSummary(...args),
	loadDemoTaskSummaries: (...args: unknown[]) => mockLoadDemoTaskSummaries(...args),
}));

import { loadThesisDetail, ThesisNotYetRevealedError } from "./data-source";

function makeFinding(id: string, agentId = "financial"): Finding {
	return {
		id,
		agent_id: agentId,
		round: 1,
		category: "valuation",
		title: `Finding ${id}`,
		description: `Description ${id}`,
		confidence: 0.85,
		tags: [],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-14T17:35:00.000Z",
	};
}

function makeThesis(id: string, evidenceIds: string[]): InvestmentThesis {
	return {
		id,
		title: `Thesis ${id}`,
		thesis: "Synthesized investment thesis",
		evidence: evidenceIds.map((finding_id) => ({
			finding_id,
			reasoning: "Supporting anchor",
			relevance: "primary" as const,
		})),
		connections_used: [],
		confidence: 0.82,
		market_size: null,
		timing: null,
		risks: [],
		votes: [],
		status: "proposed",
		created_by: "financial",
		created_at: "2026-03-14T17:40:00.000Z",
	};
}

describe("data-source loadThesisDetail", () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it("returns computed ThesisDetail directly from currentState without calling API or demo snapshot", async () => {
		const f1 = makeFinding("f-1", "financial");
		const f2 = makeFinding("f-2", "legal");
		const thesis = makeThesis("th-1", ["f-1", "f-2"]);
		const currentState: ThesisGraphState = {
			findings: [f1, f2],
			connections: [],
			theses: [thesis],
		};

		const detail = await loadThesisDetail("task-1", "th-1", currentState, undefined, {
			allowSnapshotFallback: false,
		});

		expect(detail.thesis.id).toBe("th-1");
		expect(detail.evidenceFindings.map((f) => f.id)).toEqual(["f-1", "f-2"]);
		expect(detail.emergence_score).toBe(2);
		expect(mockApi.fetchThesisDetail).not.toHaveBeenCalled();
		expect(mockLoadDemoSnapshot).not.toHaveBeenCalled();
	});

	it("throws ThesisNotYetRevealedError without fallback when allowSnapshotFallback is false", async () => {
		const emptyState: ThesisGraphState = {
			findings: [makeFinding("f-1")],
			connections: [],
			theses: [],
		};

		await expect(
			loadThesisDetail("task-1", "th-unrevealed", emptyState, undefined, { allowSnapshotFallback: false }),
		).rejects.toMatchObject({
			name: "ThesisNotYetRevealedError",
			message: "Thesis not yet revealed at current replay step",
		});

		await expect(
			loadThesisDetail("task-1", "th-unrevealed", null, undefined, { allowSnapshotFallback: false }),
		).rejects.toBeInstanceOf(ThesisNotYetRevealedError);

		expect(mockApi.fetchThesisDetail).not.toHaveBeenCalled();
		expect(mockLoadDemoSnapshot).not.toHaveBeenCalled();
	});

	it("falls back to fetchThesisDetail in live mode when allowSnapshotFallback is omitted", async () => {
		const thesis = makeThesis("th-remote", ["f-1"]);
		const expected: ThesisDetail = {
			thesis,
			evidenceFindings: [makeFinding("f-1")],
			connectionsUsed: [],
			reactionChains: {},
			allRelevantConnections: [],
			emergence_score: 1,
		};
		mockApi.fetchThesisDetail.mockResolvedValueOnce(expected);

		const signal = new AbortController().signal;
		const detail = await loadThesisDetail("task-1", "th-remote", { findings: [], connections: [], theses: [] }, signal);

		expect(detail).toEqual(expected);
		expect(mockApi.fetchThesisDetail).toHaveBeenCalledWith("task-1", "th-remote", signal);
		expect(mockLoadDemoSnapshot).not.toHaveBeenCalled();
	});

	it("routes every demo-mode operation locally with zero api.* or /api/ calls", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		vi.resetModules();
		vi.doMock("./config", () => ({ IS_DEMO_MODE: true, API_BASE: "" }));
		try {
			const demoDataSource = await import("./data-source");
			const f1 = makeFinding("f-demo", "market");
			const thesis = makeThesis("th-demo", ["f-demo"]);
			const snapshot: TaskState = {
				taskId: "openai-acquisition",
				title: "OpenAI",
				prompt: "Analyze OpenAI",
				selectedAgents: ["market"],
				status: "completed",
				startedAt: "2026-03-14T17:35:00.000Z",
				completedAt: "2026-03-14T17:50:00.000Z",
				roundState: {
					round_number: 1,
					round_phase: "complete",
					agents_ready: [],
					started_at: "2026-03-14T17:35:00.000Z",
				},
				agents: [],
				findings: [f1],
				connections: [],
				theses: [thesis],
				activity: [],
				agentMeta: [],
			};
			const taskSummaries: TaskSummary[] = [
				{
					taskId: "openai-acquisition",
					prompt: "Analyze OpenAI",
					title: "OpenAI",
					selectedAgents: ["market"],
					status: "completed",
					startedAt: "2026-03-14T17:35:00.000Z",
					completedAt: "2026-03-14T17:50:00.000Z",
				},
			];
			const summary = {
				headline: "Strong growth with governance overhang",
				overview: "Executive verdict overview.",
				stats: {
					findings: 1,
					connections: 0,
					theses: 1,
					agentsActive: 1,
					roundsCompleted: 1,
					crossAgentConnectionRate: 0,
					reactionsTotal: 0,
					reactionsCompleted: 0,
					reactionsSkipped: 0,
					conversationThreads: 0,
				},
				recommendations: [{ action: "Verify governance structure", priority: "high" }],
				riskMatrix: [],
				tensionMap: [],
			} as unknown as StructuredSummary;

			mockLoadDemoTaskSummaries.mockResolvedValueOnce(taskSummaries);
			mockLoadDemoSnapshot.mockResolvedValue(snapshot);
			mockLoadDemoSummary.mockResolvedValue(summary);

			const signal = new AbortController().signal;

			await expect(demoDataSource.listTasks(signal)).resolves.toEqual(taskSummaries);
			expect(mockLoadDemoTaskSummaries).toHaveBeenCalledWith(signal);

			await expect(demoDataSource.loadTaskState("openai-acquisition", signal)).resolves.toBe(snapshot);
			await expect(demoDataSource.loadTaskSummary("openai-acquisition", signal)).resolves.toEqual({ summary });
			await expect(demoDataSource.triggerTaskSummary("openai-acquisition", signal)).resolves.toEqual({ summary });

			// Blocked when allowSnapshotFallback: false
			await expect(
				demoDataSource.loadThesisDetail(
					"openai-acquisition",
					"th-demo",
					{ findings: [], connections: [], theses: [] },
					undefined,
					{ allowSnapshotFallback: false },
				),
			).rejects.toBeInstanceOf(demoDataSource.ThesisNotYetRevealedError);

			// Allowed by default when omitted
			const detail = await demoDataSource.loadThesisDetail("openai-acquisition", "th-demo", {
				findings: [],
				connections: [],
				theses: [],
			});
			expect(detail.thesis.id).toBe("th-demo");
			expect(detail.evidenceFindings.map((f) => f.id)).toEqual(["f-demo"]);

			// Followup uses dynamically imported offline-followup engine
			const followup = await demoDataSource.submitFollowup(
				"openai-acquisition",
				"What are the recommended next steps?",
				null,
				null,
				signal,
			);
			expect(followup.answer).toContain("Verify governance structure");

			// Mutating live API actions fail fast locally in demo mode
			await expect(demoDataSource.createTask("New prompt")).rejects.toThrow(/unavailable in static demo mode/i);
			await expect(demoDataSource.cancelTask("openai-acquisition")).rejects.toThrow(/unavailable in static demo mode/i);

			for (const fn of Object.values(mockApi)) {
				expect(fn).not.toHaveBeenCalled();
			}
			expect(fetchSpy).not.toHaveBeenCalled();
		} finally {
			fetchSpy.mockRestore();
			vi.doUnmock("./config");
			vi.resetModules();
		}
	});
});
