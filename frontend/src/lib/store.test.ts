import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRouteURL, DEFAULT_REPLAY_SPEED, parseRouteState } from "./router";
import type { Connection, Finding, InvestmentThesis, TaskState, TaskSummary } from "./types";

const mockDataCreateTask = vi.fn();
const mockListTasks = vi.fn();
const mockLoadTaskState = vi.fn();

vi.mock("./data-source", () => ({
	createTask: (...args: unknown[]) => mockDataCreateTask(...args),
	listTasks: (...args: unknown[]) => mockListTasks(...args),
	loadTaskState: (...args: unknown[]) => mockLoadTaskState(...args),
}));

import { DEFAULT_GRAPH_FILTERS, useAppStore } from "./store";

function makeFinding(id: string, title = `Finding ${id}`): Finding {
	return {
		id,
		agent_id: "financial",
		round: 1,
		category: "valuation",
		title,
		description: `Detail for ${id}`,
		confidence: 0.8,
		tags: [],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-14T17:35:00.000Z",
	};
}

function makeThesis(id: string): InvestmentThesis {
	return {
		id,
		title: `Thesis ${id}`,
		thesis: "Core thesis",
		evidence: [],
		connections_used: [],
		confidence: 0.85,
		market_size: null,
		timing: null,
		risks: [],
		votes: [],
		status: "proposed",
		created_by: "financial",
		created_at: "2026-03-14T17:40:00.000Z",
	};
}

describe("store deep-link and filter sanitization", () => {
	afterEach(() => {
		vi.clearAllMocks();
		vi.unstubAllGlobals();
		useAppStore.setState({
			tasks: [],
			demoEntries: [],
			selectedTaskId: null,
			isInvalidTaskPath: false,
			archivedState: null,
			archivedLoading: false,
			archivedError: null,
			activeGraphState: null,
			agentMeta: [],
			creating: false,
			error: null,
			replayMode: false,
			replayDeepLink: null,
			replayCursor: null,
			thesisOverlay: null,
			findingOverlay: null,
			drawerBackStack: [],
			activeAgentId: null,
			pendingThesisId: null,
			pendingFindingId: null,
			pendingAgentId: null,
			focusedNodeId: null,
			selectedGraphThesisId: null,
			graphFilters: { ...DEFAULT_GRAPH_FILTERS },
		});
	});

	it("tracks isInvalidTaskPath via applyRouteState and clears it on selectTask/deselectTask", () => {
		const invalidRoute = parseRouteState("/tasks/bad!id");
		useAppStore.getState().applyRouteState(invalidRoute);
		expect(useAppStore.getState().selectedTaskId).toBeNull();
		expect(useAppStore.getState().isInvalidTaskPath).toBe(true);

		useAppStore.getState().selectTask("openai-acquisition");
		expect(useAppStore.getState().selectedTaskId).toBe("openai-acquisition");
		expect(useAppStore.getState().isInvalidTaskPath).toBe(false);

		useAppStore.getState().applyRouteState(parseRouteState("/tasks/bad!id"));
		expect(useAppStore.getState().isInvalidTaskPath).toBe(true);
		useAppStore.getState().deselectTask();
		expect(useAppStore.getState().isInvalidTaskPath).toBe(false);
	});

	it("scrubs invalid focus, hidden agents, and out-of-range round via validateFocusAndFilters", () => {
		useAppStore
			.getState()
			.applyRouteState(
				parseRouteState("/tasks/openai-acquisition", "?focus=thesis:bogus-id&hide=legal,ghost&r=12&rm=cumulative"),
			);

		expect(useAppStore.getState().focusedNodeId).toBe("thesis:bogus-id");
		expect(useAppStore.getState().selectedGraphThesisId).toBe("bogus-id");
		expect(useAppStore.getState().graphFilters.hiddenAgents).toEqual(["legal", "ghost"]);
		expect(useAppStore.getState().graphFilters.round).toBe(12);

		useAppStore.getState().validateFocusAndFilters({
			findingIds: new Set(["f-1"]),
			thesisIds: new Set(["t-1"]),
			agentIds: new Set(["financial", "legal"]),
			availableRounds: [1, 2, 3, 4, 5],
		});

		const next = useAppStore.getState();
		expect(next.focusedNodeId).toBeNull();
		expect(next.selectedGraphThesisId).toBeNull();
		expect(next.graphFilters.hiddenAgents).toEqual(["legal"]);
		expect(next.graphFilters.round).toBeNull();
		expect(next.graphFilters.roundMode).toBe("exact");
		expect(next.getCurrentRouteState()).toEqual({
			taskId: "openai-acquisition",
			hide: ["legal"],
		});

		// Valid focus node & round are preserved
		useAppStore
			.getState()
			.applyRouteState(parseRouteState("/tasks/openai-acquisition", "?focus=f-1&r=3&rm=cumulative"));
		useAppStore.getState().validateFocusAndFilters({
			findingIds: new Set(["f-1"]),
			thesisIds: new Set(["t-1"]),
			agentIds: new Set(["financial", "legal"]),
			availableRounds: [1, 2, 3, 4, 5],
		});
		expect(useAppStore.getState().focusedNodeId).toBe("f-1");
		expect(useAppStore.getState().graphFilters.round).toBe(3);
		expect(useAppStore.getState().graphFilters.roundMode).toBe("cumulative");
	});

	it("clears pending deep-link params from route state via clearPendingDeepLinks", () => {
		useAppStore.getState().applyRouteState(parseRouteState("/tasks/openai-acquisition", "?thesis=bogus-thesis"));
		expect(useAppStore.getState().getCurrentRouteState().thesis).toBe("bogus-thesis");

		useAppStore.getState().clearPendingDeepLinks({ thesis: true });
		expect(useAppStore.getState().pendingThesisId).toBeNull();
		expect(useAppStore.getState().getCurrentRouteState().thesis).toBeUndefined();
	});

	it("omits default replay speed (8x) and preserves non-default speeds (1x, 2x, 4x) in route state", () => {
		expect(DEFAULT_REPLAY_SPEED).toBe(8);
		useAppStore.setState({
			selectedTaskId: "openai-acquisition",
			replayMode: true,
			replayDeepLink: null,
			replayCursor: { step: 12, speed: 8 },
		});
		expect(useAppStore.getState().getCurrentRouteState()).toEqual({
			taskId: "openai-acquisition",
			mode: "replay",
			step: 12,
		});
		expect(buildRouteURL(useAppStore.getState().getCurrentRouteState())).toBe(
			"/tasks/openai-acquisition?mode=replay&step=12",
		);

		useAppStore.getState().setReplayCursor({ step: 12, speed: 1 });
		expect(useAppStore.getState().getCurrentRouteState()).toEqual({
			taskId: "openai-acquisition",
			mode: "replay",
			step: 12,
			speed: 1,
		});
		expect(buildRouteURL(useAppStore.getState().getCurrentRouteState())).toBe(
			"/tasks/openai-acquisition?mode=replay&step=12&speed=1",
		);

		useAppStore.getState().setReplayCursor({ step: 12, speed: 4 });
		expect(useAppStore.getState().getCurrentRouteState()).toEqual({
			taskId: "openai-acquisition",
			mode: "replay",
			step: 12,
			speed: 4,
		});
		expect(buildRouteURL(useAppStore.getState().getCurrentRouteState())).toBe(
			"/tasks/openai-acquisition?mode=replay&step=12&speed=4",
		);

		useAppStore.setState({
			replayCursor: null,
			replayDeepLink: { round: 2, speed: 2 },
		});
		expect(useAppStore.getState().getCurrentRouteState()).toEqual({
			taskId: "openai-acquisition",
			mode: "replay",
			round: 2,
			speed: 2,
		});
		expect(buildRouteURL(useAppStore.getState().getCurrentRouteState())).toBe(
			"/tasks/openai-acquisition?mode=replay&round=2&speed=2",
		);
	});

	it("bails out of setActiveGraphState when findings, connections, and theses references are unchanged", () => {
		const findings: [] = [];
		const connections: [] = [];
		const theses: [] = [];
		const listener = vi.fn();
		const unsubscribe = useAppStore.subscribe(listener);

		try {
			useAppStore.getState().setActiveGraphState({ findings, connections, theses });
			expect(listener).toHaveBeenCalledTimes(1);
			const initialRef = useAppStore.getState().activeGraphState;

			useAppStore.getState().setActiveGraphState({ findings, connections, theses });
			expect(listener).toHaveBeenCalledTimes(1);
			expect(useAppStore.getState().activeGraphState).toBe(initialRef);

			useAppStore.getState().setActiveGraphState({ findings: [], connections, theses });
			expect(listener).toHaveBeenCalledTimes(2);

			useAppStore.getState().setActiveGraphState(null);
			expect(listener).toHaveBeenCalledTimes(3);

			useAppStore.getState().setActiveGraphState(null);
			expect(listener).toHaveBeenCalledTimes(3);
		} finally {
			unsubscribe();
		}
	});

	it("resets graphFilters when toggling replay mode via setReplayMode or same-task selectTask", () => {
		useAppStore.getState().selectTask("openai-acquisition");
		useAppStore.getState().setGraphFilters({
			relationships: ["contradicts"],
			connectedOnly: true,
			round: 3,
			roundMode: "cumulative",
			hiddenAgents: ["legal"],
			searchQuery: "antitrust",
		});

		useAppStore.getState().setReplayMode(true);
		expect(useAppStore.getState().replayMode).toBe(true);
		expect(useAppStore.getState().graphFilters).toEqual(DEFAULT_GRAPH_FILTERS);

		useAppStore.getState().setGraphFilters({
			relationships: ["supports"],
			connectedOnly: true,
			hiddenAgents: ["market"],
			searchQuery: "margins",
		});

		useAppStore.getState().setReplayMode(false);
		expect(useAppStore.getState().replayMode).toBe(false);
		expect(useAppStore.getState().graphFilters).toEqual(DEFAULT_GRAPH_FILTERS);

		// Same-task selectTask replay toggle also resets all graphFilters
		useAppStore.getState().setGraphFilters({
			relationships: ["contradicts"],
			connectedOnly: true,
			round: 2,
			searchQuery: "query",
		});
		useAppStore.getState().selectTask("openai-acquisition", { replay: true });
		expect(useAppStore.getState().replayMode).toBe(true);
		expect(useAppStore.getState().graphFilters).toEqual(DEFAULT_GRAPH_FILTERS);
	});

	it("clears agentMeta on task switch, deselect, route task switch, and createTask", async () => {
		const meta = [
			{
				id: "financial",
				label: "Financial Analyst",
				color: "#3b82f6",
				description: "Financial modeling and valuation",
			},
		];
		useAppStore.getState().selectTask("task-a");
		useAppStore.getState().setAgentMeta(meta);
		expect(useAppStore.getState().agentMeta).toEqual(meta);

		// Same-task replay toggle keeps agentMeta
		useAppStore.getState().selectTask("task-a", { replay: true });
		expect(useAppStore.getState().agentMeta).toEqual(meta);

		// Switching to a different task clears agentMeta
		useAppStore.getState().selectTask("task-b");
		expect(useAppStore.getState().agentMeta).toEqual([]);

		// Deselecting clears agentMeta
		useAppStore.getState().setAgentMeta(meta);
		useAppStore.getState().deselectTask();
		expect(useAppStore.getState().agentMeta).toEqual([]);

		// applyRouteState preserves agentMeta on same task and clears on task switch
		useAppStore.getState().selectTask("task-a");
		useAppStore.getState().setAgentMeta(meta);
		useAppStore.getState().applyRouteState(parseRouteState("/tasks/task-a", "?tab=graph"));
		expect(useAppStore.getState().agentMeta).toEqual(meta);

		useAppStore.getState().applyRouteState(parseRouteState("/tasks/task-c"));
		expect(useAppStore.getState().agentMeta).toEqual([]);

		// createTask clears agentMeta
		useAppStore.getState().setAgentMeta(meta);
		mockDataCreateTask.mockResolvedValueOnce({ taskId: "task-new" });
		mockListTasks.mockResolvedValueOnce([]);
		await useAppStore.getState().createTask("Analyze Nvidia");
		expect(useAppStore.getState().selectedTaskId).toBe("task-new");
		expect(useAppStore.getState().agentMeta).toEqual([]);
	});

	it("guards createTask against synchronous double-submission while creating is true", async () => {
		const deferred: { resolve?: (val: { taskId: string }) => void } = {};
		mockDataCreateTask.mockImplementationOnce(
			() =>
				new Promise<{ taskId: string }>((resolve) => {
					deferred.resolve = resolve;
				}),
		);
		mockListTasks.mockResolvedValue([]);

		const firstCall = useAppStore.getState().createTask("First prompt", ["financial"]);
		expect(useAppStore.getState().creating).toBe(true);

		const secondCall = useAppStore.getState().createTask("Duplicate prompt", ["legal"]);
		expect(mockDataCreateTask).toHaveBeenCalledTimes(1);

		deferred.resolve?.({ taskId: "task-123" });
		await Promise.all([firstCall, secondCall]);

		expect(mockDataCreateTask).toHaveBeenCalledTimes(1);
		expect(useAppStore.getState().creating).toBe(false);
		expect(useAppStore.getState().selectedTaskId).toBe("task-123");
	});

	it("supports unified drawerBackStack across Thesis -> Finding -> Finding and Agent -> Thesis flows", () => {
		const f1 = makeFinding("f-1", "Valuation Anchor");
		const f2 = makeFinding("f-2", "Margin Contraction");
		const allFindings = [f1, f2];
		const allConnections: Connection[] = [];
		const th1 = makeThesis("th-1");

		useAppStore.getState().selectTask("openai-acquisition");
		useAppStore.getState().setActiveGraphState({ findings: allFindings, connections: allConnections, theses: [th1] });
		useAppStore
			.getState()
			.setAgentMeta([
				{ id: "financial", label: "Financial Analyst", color: "#3b82f6", description: "Financial modeling" },
			]);

		// Thesis -> Finding 1 -> Finding 2 -> Back -> Back to Thesis
		useAppStore.getState().openThesis("openai-acquisition", "th-1");
		expect(useAppStore.getState().drawerBackStack).toEqual([]);

		useAppStore.getState().openFinding(f1, allFindings, allConnections, { pushParent: true });
		expect(useAppStore.getState().thesisOverlay).toBeNull();
		expect(useAppStore.getState().findingOverlay?.finding.id).toBe("f-1");
		expect(useAppStore.getState().drawerBackStack).toEqual([
			{ kind: "thesis", taskId: "openai-acquisition", thesisId: "th-1", label: "T1" },
		]);

		useAppStore.getState().navigateToFinding(f2);
		expect(useAppStore.getState().findingOverlay?.finding.id).toBe("f-2");
		expect(useAppStore.getState().drawerBackStack).toHaveLength(2);
		expect(useAppStore.getState().drawerBackStack[1]).toMatchObject({ kind: "finding", finding: f1, label: "#1" });

		useAppStore.getState().goBackDrawer();
		expect(useAppStore.getState().findingOverlay?.finding.id).toBe("f-1");
		expect(useAppStore.getState().drawerBackStack).toHaveLength(1);

		useAppStore.getState().goBackDrawer();
		expect(useAppStore.getState().findingOverlay).toBeNull();
		expect(useAppStore.getState().thesisOverlay).toEqual({ taskId: "openai-acquisition", thesisId: "th-1" });
		expect(useAppStore.getState().drawerBackStack).toEqual([]);

		// Agent -> Thesis -> Back to Agent
		useAppStore.getState().setActiveAgentId("financial");
		expect(useAppStore.getState().activeAgentId).toBe("financial");
		expect(useAppStore.getState().drawerBackStack).toEqual([]);

		useAppStore.getState().openThesis("openai-acquisition", "th-1", { pushParent: true });
		expect(useAppStore.getState().activeAgentId).toBeNull();
		expect(useAppStore.getState().thesisOverlay).toEqual({ taskId: "openai-acquisition", thesisId: "th-1" });
		expect(useAppStore.getState().drawerBackStack).toEqual([
			{ kind: "agent", agentId: "financial", label: "Financial Analyst" },
		]);

		useAppStore.getState().goBackDrawer();
		expect(useAppStore.getState().thesisOverlay).toBeNull();
		expect(useAppStore.getState().activeAgentId).toBe("financial");
		expect(useAppStore.getState().drawerBackStack).toEqual([]);

		// Closing or focusing clears drawerBackStack
		useAppStore.getState().openThesis("openai-acquisition", "th-1", { pushParent: true });
		expect(useAppStore.getState().drawerBackStack).toHaveLength(1);
		useAppStore.getState().closeThesis();
		expect(useAppStore.getState().drawerBackStack).toEqual([]);

		// Caps drawerBackStack at 20 entries
		const manyFindings = Array.from({ length: 25 }, (_, i) => makeFinding(`fn-${i + 1}`));
		useAppStore.getState().openFinding(manyFindings[0], manyFindings, []);
		for (let i = 1; i < manyFindings.length; i++) {
			useAppStore.getState().navigateToFinding(manyFindings[i]);
		}
		expect(useAppStore.getState().drawerBackStack).toHaveLength(20);
		expect(useAppStore.getState().drawerBackStack[0]).toMatchObject({ kind: "finding", label: "#5" });
		expect(useAppStore.getState().drawerBackStack[19]).toMatchObject({ kind: "finding", label: "#24" });
	});

	it("clears invalid focus via clearInvalidFocus in both live and replay modes", () => {
		useAppStore.setState({
			selectedTaskId: "openai-acquisition",
			replayMode: true,
			focusedNodeId: "thesis:missing-thesis",
			selectedGraphThesisId: "missing-thesis",
		});

		useAppStore.getState().clearInvalidFocus({
			findingIds: new Set(),
			thesisIds: new Set(),
		});
		expect(useAppStore.getState().focusedNodeId).toBeNull();
		expect(useAppStore.getState().selectedGraphThesisId).toBeNull();

		useAppStore.setState({
			focusedNodeId: "f-valid",
			selectedGraphThesisId: null,
		});
		useAppStore.getState().clearInvalidFocus({
			findingIds: new Set(["f-valid"]),
			thesisIds: new Set(),
		});
		expect(useAppStore.getState().focusedNodeId).toBe("f-valid");
	});

	it("normalizes demo UUID aliases in applyRouteState and syncs canonical slug URL via replaceState", async () => {
		const pushState = vi.fn();
		const replaceState = vi.fn();
		vi.stubGlobal("window", {
			location: {
				pathname: "/tasks/63ff2df5-44b4-47e1-92ed-fd032b51b70c",
				search: "?mode=replay&step=10&rel=contradicts",
			},
			history: { pushState, replaceState },
		});

		vi.resetModules();
		vi.doMock("./config", () => ({ IS_DEMO_MODE: true, API_BASE: "" }));
		try {
			const demoStoreModule = await import("./store");
			const demoStore = demoStoreModule.useAppStore;
			demoStore.getState().setDemoEntries([
				{
					id: "openai-acquisition",
					metadata: {
						taskId: "63ff2df5-44b4-47e1-92ed-fd032b51b70c",
						prompt: "Analyze OpenAI acquisition",
						recordedAt: "2026-03-14T17:35:00.000Z",
						eventCount: 500,
						selectedAgents: ["financial", "legal"],
					},
				},
			]);

			const aliasRoute = parseRouteState(
				"/tasks/63ff2df5-44b4-47e1-92ed-fd032b51b70c",
				"?mode=replay&step=10&rel=contradicts",
			);
			demoStore.getState().applyRouteState(aliasRoute);

			const state = demoStore.getState();
			expect(state.selectedTaskId).toBe("openai-acquisition");
			expect(state.replayMode).toBe(true);
			expect(state.graphFilters.relationships).toEqual(["contradicts"]);
			expect(replaceState).toHaveBeenCalledTimes(1);
			expect(replaceState).toHaveBeenCalledWith(
				expect.objectContaining({ taskId: "openai-acquisition", mode: "replay", step: 10, rel: ["contradicts"] }),
				"",
				"/tasks/openai-acquisition?mode=replay&step=10&rel=contradicts",
			);
			expect(pushState).not.toHaveBeenCalled();
		} finally {
			vi.doUnmock("./config");
			vi.resetModules();
		}
	});

	it("refreshes navigateToFinding graph context from live activeGraphState", () => {
		const f1: Finding = {
			id: "f-live-1",
			agent_id: "financial",
			round: 1,
			category: "financials",
			title: "Initial finding",
			description: "Initial finding description",
			confidence: 0.85,
			tags: [],
			references: [],
			parent_finding_id: null,
			created_at: "2026-03-14T17:35:00.000Z",
		};
		const f2: Finding = {
			...f1,
			id: "f-live-2",
			agent_id: "legal",
			title: "Newly streamed reaction",
			parent_finding_id: "f-live-1",
		};
		const c1: Connection = {
			id: "c-live-1",
			from_finding_id: "f-live-2",
			to_finding_id: "f-live-1",
			relationship: "contradicts",
			strength: 0.8,
			reasoning: "Challenges initial estimate",
			created_by: "legal",
			round: 1,
			created_at: "2026-03-14T17:36:00.000Z",
		};

		useAppStore.getState().setActiveGraphState({ findings: [f1], connections: [], theses: [] });
		useAppStore.getState().openFinding(f1, [f1], []);

		// Stream a new finding + connection while FindingDetail stays open
		useAppStore.getState().setActiveGraphState({ findings: [f1, f2], connections: [c1], theses: [] });
		useAppStore.getState().navigateToFinding(f2);

		const next = useAppStore.getState();
		expect(next.findingOverlay?.finding.id).toBe("f-live-2");
		expect(next.findingOverlay?.allFindings.map((f) => f.id)).toEqual(["f-live-1", "f-live-2"]);
		expect(next.findingOverlay?.allConnections.map((c) => c.id)).toEqual(["c-live-1"]);
		expect(next.drawerBackStack).toHaveLength(1);
		expect(next.drawerBackStack[0]).toMatchObject({
			kind: "finding",
			finding: f1,
			label: "#1",
		});

		const nonceBefore = useAppStore.getState().graphFocusNonce;
		useAppStore.getState().focusFindingOnGraph("f-live-2");
		expect(useAppStore.getState().graphFocusNonce).toBe(nonceBefore + 1);
		useAppStore.getState().focusThesisOnGraph("th-1");
		expect(useAppStore.getState().graphFocusNonce).toBe(nonceBefore + 2);
	});

	it("ignores stale out-of-order loadArchivedState responses and non-DOMException aborts", async () => {
		const makeTaskState = (taskId: string, title: string): TaskState => ({
			taskId,
			prompt: title,
			title,
			selectedAgents: ["financial"],
			status: "completed",
			startedAt: "2026-03-14T17:35:00.000Z",
			completedAt: "2026-03-14T17:40:00.000Z",
			roundState: {
				round_number: 1,
				round_phase: "complete",
				agents_ready: [],
				started_at: "2026-03-14T17:35:00.000Z",
			},
			agents: [],
			agentMeta: [],
			findings: [makeFinding(`f-${taskId}`)],
			connections: [],
			theses: [],
			activity: [],
		});

		const firstDeferred: { resolve?: (s: TaskState) => void; reject?: (e: unknown) => void } = {};
		const secondDeferred: { resolve?: (s: TaskState) => void } = {};

		mockLoadTaskState
			.mockImplementationOnce(
				() =>
					new Promise<TaskState>((resolve, reject) => {
						firstDeferred.resolve = resolve;
						firstDeferred.reject = reject;
					}),
			)
			.mockImplementationOnce(
				() =>
					new Promise<TaskState>((resolve) => {
						secondDeferred.resolve = resolve;
					}),
			);

		useAppStore.getState().selectTask("task-a");
		const staleLoad = useAppStore.getState().loadArchivedState("task-a");
		const freshLoad = useAppStore.getState().loadArchivedState("task-a");

		// Fresh load resolves first
		secondDeferred.resolve?.(makeTaskState("task-a", "Fresh Title"));
		await freshLoad;
		expect(useAppStore.getState().archivedState?.title).toBe("Fresh Title");
		expect(useAppStore.getState().archivedLoading).toBe(false);

		// Stale load resolves later -> must NOT overwrite fresh state
		firstDeferred.resolve?.(makeTaskState("task-a", "Stale Title"));
		await staleLoad;
		expect(useAppStore.getState().archivedState?.title).toBe("Fresh Title");
		expect(useAppStore.getState().archivedError).toBeNull();

		// Non-DOMException AbortError (plain Error with name === "AbortError") is ignored cleanly
		mockLoadTaskState.mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));
		await useAppStore.getState().loadArchivedState("task-a");
		expect(useAppStore.getState().archivedError).toBeNull();
		expect(useAppStore.getState().archivedLoading).toBe(false);

		// Signal aborted with custom non-Error reason is also ignored cleanly
		const controller = new AbortController();
		controller.abort("switched-task");
		mockLoadTaskState.mockRejectedValueOnce("switched-task");
		await useAppStore.getState().loadArchivedState("task-a", controller.signal);
		expect(useAppStore.getState().archivedError).toBeNull();
		expect(useAppStore.getState().archivedLoading).toBe(false);
	});

	it("preserves user task navigation during in-flight createTask and avoids clobbering fresher SSE task lists", async () => {
		const createDeferred: { resolve?: (val: { taskId: string }) => void } = {};
		const listDeferred: { resolve?: (tasks: TaskSummary[]) => void } = {};
		mockDataCreateTask.mockImplementationOnce(
			() =>
				new Promise<{ taskId: string }>((resolve) => {
					createDeferred.resolve = resolve;
				}),
		);
		mockListTasks.mockImplementationOnce(
			() =>
				new Promise<TaskSummary[]>((resolve) => {
					listDeferred.resolve = resolve;
				}),
		);

		useAppStore.getState().selectTask("task-initial");
		const createPromise = useAppStore.getState().createTask("New prompt", ["financial"]);

		// User navigates to another task while creation is still in flight
		useAppStore.getState().selectTask("task-user-picked");
		createDeferred.resolve?.({ taskId: "task-created" });
		await createPromise;

		// User's active selection is preserved while the new task appears in the task list
		expect(useAppStore.getState().selectedTaskId).toBe("task-user-picked");
		expect(useAppStore.getState().tasks.some((t) => t.taskId === "task-created")).toBe(true);

		// Fresher SSE setTasks arrives before background listTasks() settles
		const fresherFromSSE: TaskSummary[] = [
			{
				taskId: "task-created",
				prompt: "New prompt",
				title: "Server-titled prompt",
				selectedAgents: ["financial"],
				status: "running",
				startedAt: "2026-03-14T17:35:00.000Z",
				completedAt: null,
			},
		];
		useAppStore.getState().setTasks(fresherFromSSE);

		// Stale background listTasks resolves with outdated empty list -> must NOT clobber fresher SSE state
		listDeferred.resolve?.([]);
		await Promise.resolve();
		await Promise.resolve();
		expect(useAppStore.getState().tasks).toEqual(fresherFromSSE);
	});

	it("normalizes direct ?mode=replay&speed=8 landings via replaceState while preserving replay playback and non-default speeds", async () => {
		const pushState = vi.fn();
		const replaceState = vi.fn();
		const location = {
			pathname: "/tasks/openai-acquisition",
			search: "?mode=replay&speed=8",
		};
		vi.stubGlobal("window", { location, history: { pushState, replaceState } });

		vi.resetModules();
		vi.doMock("./config", () => ({ IS_DEMO_MODE: true, API_BASE: "" }));
		try {
			const demoStoreModule = await import("./store");
			const demoStore = demoStoreModule.useAppStore;

			expect(demoStore.getState().selectedTaskId).toBe("openai-acquisition");
			expect(demoStore.getState().replayMode).toBe(true);
			expect(demoStore.getState().replayDeepLink).toEqual({
				step: undefined,
				round: undefined,
				speed: DEFAULT_REPLAY_SPEED,
			});
			expect(replaceState).toHaveBeenCalledTimes(1);
			expect(replaceState).toHaveBeenCalledWith(
				{ taskId: "openai-acquisition", mode: "replay" },
				"",
				"/tasks/openai-acquisition?mode=replay",
			);
			expect(pushState).not.toHaveBeenCalled();

			// Also normalizes on popstate / applyRouteState while preserving other query parameters
			location.search = "?mode=replay&step=12&speed=8";
			demoStore
				.getState()
				.applyRouteState(parseRouteState("/tasks/openai-acquisition", "?mode=replay&step=12&speed=8"));
			expect(replaceState).toHaveBeenCalledTimes(2);
			expect(replaceState).toHaveBeenLastCalledWith(
				{ taskId: "openai-acquisition", mode: "replay", step: 12 },
				"",
				"/tasks/openai-acquisition?mode=replay&step=12",
			);

			// Non-default speed (4x) is preserved without triggering replaceState
			location.search = "?mode=replay&speed=4";
			demoStore.getState().applyRouteState(parseRouteState("/tasks/openai-acquisition", "?mode=replay&speed=4"));
			expect(replaceState).toHaveBeenCalledTimes(2);
			expect(demoStore.getState().replayDeepLink?.speed).toBe(4);
		} finally {
			vi.doUnmock("./config");
			vi.resetModules();
		}
	});
});
