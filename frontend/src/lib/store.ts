import { create } from "zustand";
import { getAgentLabel } from "./agents";
import { isAbortError } from "./api";
import type { ThesisGraphState } from "./compute-thesis-detail";
import { IS_DEMO_MODE } from "./config";
import { createTask as dataCreateTask, listTasks, loadTaskState } from "./data-source";
import type { DemoRunIndexEntry } from "./demo-source";
import {
	DEFAULT_REPLAY_SPEED,
	parseRouteState,
	type RouteReplaySpeed,
	type RouteRoundMode,
	type RouteState,
	type RouteTab,
	syncRouteState,
} from "./router";
import type { AgentId, AgentMeta, Connection, ConnectionRelationship, Finding, TaskState, TaskSummary } from "./types";

export interface GraphFilterState {
	relationships: ConnectionRelationship[];
	connectedOnly: boolean;
	round: number | null;
	roundMode: RouteRoundMode;
	hiddenAgents: string[];
	searchQuery: string;
}

export const DEFAULT_GRAPH_FILTERS: GraphFilterState = {
	relationships: [],
	connectedOnly: false,
	round: null,
	roundMode: "exact",
	hiddenAgents: [],
	searchQuery: "",
};

export interface ReplayDeepLink {
	step?: number;
	round?: number;
	speed?: RouteReplaySpeed;
}

export interface ValidGraphEntities {
	findingIds: ReadonlySet<string>;
	thesisIds: ReadonlySet<string>;
	agentIds: ReadonlySet<string>;
	availableRounds: ReadonlyArray<number>;
}

export type DrawerBackEntry =
	| { kind: "thesis"; taskId: string; thesisId: string; label: string }
	| { kind: "finding"; finding: Finding; allFindings: Finding[]; allConnections: Connection[]; label: string }
	| { kind: "agent"; agentId: AgentId; label: string };

export interface DrawerNavOptions {
	pushParent?: boolean;
	parentLabel?: string;
}

const MAX_DRAWER_BACK_STACK = 20;

function formatFindingBackLabel(finding: Finding, allFindings: Finding[]): string {
	const idx = allFindings.findIndex((f) => f.id === finding.id);
	if (idx >= 0) return `#${idx + 1}`;
	return finding.title || "Finding";
}

function formatThesisBackLabel(state: AppState, thesisId: string): string {
	const theses = state.activeGraphState?.theses ?? state.archivedState?.theses;
	if (theses) {
		const idx = theses.findIndex((t) => t.id === thesisId);
		if (idx >= 0) return `T${idx + 1}`;
	}
	return "Thesis";
}

function formatAgentBackLabel(state: AppState, agentId: AgentId): string {
	return getAgentLabel(agentId, state.agentMeta);
}

const RESET_OVERLAY_STATE = {
	thesisOverlay: null,
	findingOverlay: null,
	drawerBackStack: [] as DrawerBackEntry[],
	activeAgentId: null,
	pendingThesisId: null,
	pendingFindingId: null,
	pendingAgentId: null,
};

const RESET_TASK_STATE = {
	...RESET_OVERLAY_STATE,
	isInvalidTaskPath: false,
	archivedState: null,
	archivedLoading: false,
	archivedError: null,
	activeGraphState: null,
	agentMeta: [] as AgentMeta[],
	replayMode: false,
	replayDeepLink: null,
	replayCursor: null,
	error: null,
	mobileTab: "summary" as RouteTab,
	graphFilters: { ...DEFAULT_GRAPH_FILTERS },
	focusedNodeId: null,
	highlightedThesisId: null,
	selectedGraphThesisId: null,
};

function getCurrentDrawerBackEntry(state: AppState, parentLabel?: string): DrawerBackEntry | null {
	if (state.findingOverlay) {
		return {
			kind: "finding",
			finding: state.findingOverlay.finding,
			allFindings: state.findingOverlay.allFindings,
			allConnections: state.findingOverlay.allConnections,
			label: parentLabel || formatFindingBackLabel(state.findingOverlay.finding, state.findingOverlay.allFindings),
		};
	}
	if (state.thesisOverlay) {
		return {
			kind: "thesis",
			taskId: state.thesisOverlay.taskId,
			thesisId: state.thesisOverlay.thesisId,
			label: parentLabel || formatThesisBackLabel(state, state.thesisOverlay.thesisId),
		};
	}
	if (state.activeAgentId) {
		return {
			kind: "agent",
			agentId: state.activeAgentId,
			label: parentLabel || formatAgentBackLabel(state, state.activeAgentId),
		};
	}
	return null;
}

function pushBackEntry(stack: DrawerBackEntry[], entry: DrawerBackEntry | null): DrawerBackEntry[] {
	if (!entry) return stack;
	const next = [...stack, entry];
	return next.length > MAX_DRAWER_BACK_STACK ? next.slice(next.length - MAX_DRAWER_BACK_STACK) : next;
}

function computeValidFocus(
	state: Pick<AppState, "focusedNodeId" | "selectedGraphThesisId">,
	valid: Pick<ValidGraphEntities, "findingIds" | "thesisIds">,
): { focusedNodeId: string | null; selectedGraphThesisId: string | null } {
	let nextFocusedNodeId = state.focusedNodeId;
	let nextSelectedGraphThesisId = state.selectedGraphThesisId;

	if (nextFocusedNodeId) {
		if (nextFocusedNodeId.startsWith("thesis:")) {
			const tid = nextFocusedNodeId.slice(7);
			if (!valid.thesisIds.has(tid)) {
				nextFocusedNodeId = null;
				nextSelectedGraphThesisId = null;
			}
		} else if (!valid.findingIds.has(nextFocusedNodeId)) {
			nextFocusedNodeId = null;
		}
	}

	if (nextSelectedGraphThesisId && !valid.thesisIds.has(nextSelectedGraphThesisId)) {
		nextSelectedGraphThesisId = null;
		if (nextFocusedNodeId === `thesis:${state.selectedGraphThesisId}`) {
			nextFocusedNodeId = null;
		}
	}

	return { focusedNodeId: nextFocusedNodeId, selectedGraphThesisId: nextSelectedGraphThesisId };
}

function extractValidEntitiesFromState(state: TaskState): ValidGraphEntities {
	const findingIds = new Set(state.findings.map((f) => f.id));
	const thesisIds = new Set(state.theses.map((t) => t.id));
	const agentIds = new Set<string>([
		...(state.agentMeta ?? []).map((m) => m.id),
		...(state.selectedAgents ?? []),
		...(state.agents ?? []).map((a) => a.agent_id),
		...state.findings.map((f) => f.agent_id),
	]);
	const roundSet = new Set<number>();
	for (const f of state.findings) roundSet.add(f.round);
	const availableRounds = [...roundSet].sort((a, b) => a - b);
	return { findingIds, thesisIds, agentIds, availableRounds };
}

function routeToGraphFilters(route: RouteState): GraphFilterState {
	return {
		relationships: route.rel ?? [],
		connectedOnly: route.linked ?? false,
		round: route.r ?? null,
		roundMode: route.rm ?? "exact",
		hiddenAgents: route.hide ?? [],
		searchQuery: route.q ?? "",
	};
}

function routeToReplayDeepLink(route: RouteState): ReplayDeepLink | null {
	if (route.mode !== "replay") return null;
	if (route.step === undefined && route.round === undefined && route.speed === undefined) return null;
	return {
		step: route.step,
		round: route.round,
		speed: route.speed,
	};
}

function extractThesisFromFocus(focus: string | undefined): string | null {
	if (!focus?.startsWith("thesis:")) return null;
	const thesisId = focus.slice(7).trim();
	return thesisId || null;
}

function isMobileViewport(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(max-width: 1023px)").matches
	);
}

function resolvePendingOverlayIds(route: RouteState): {
	pendingThesisId: string | null;
	pendingFindingId: string | null;
	pendingAgentId: string | null;
} {
	const pendingThesisId = route.thesis ?? null;
	const pendingFindingId = pendingThesisId ? null : (route.finding ?? null);
	const pendingAgentId = pendingThesisId || pendingFindingId ? null : (route.agent ?? null);
	return { pendingThesisId, pendingFindingId, pendingAgentId };
}

function filtersEqual(a: GraphFilterState, b: GraphFilterState): boolean {
	return (
		a.connectedOnly === b.connectedOnly &&
		a.round === b.round &&
		a.roundMode === b.roundMode &&
		a.searchQuery === b.searchQuery &&
		a.relationships.length === b.relationships.length &&
		a.relationships.every((v, i) => v === b.relationships[i]) &&
		a.hiddenAgents.length === b.hiddenAgents.length &&
		a.hiddenAgents.every((v, i) => v === b.hiddenAgents[i])
	);
}

interface AppState {
	tasks: TaskSummary[];
	demoEntries: DemoRunIndexEntry[];
	selectedTaskId: string | null;
	isInvalidTaskPath: boolean;
	archivedState: TaskState | null;
	archivedLoading: boolean;
	archivedError: string | null;

	activeGraphState: ThesisGraphState | null;

	replayMode: boolean;
	replayDeepLink: ReplayDeepLink | null;
	replayCursor: ReplayDeepLink | null;

	creating: boolean;
	error: string | null;

	agentMeta: AgentMeta[];

	thesisOverlay: { taskId: string; thesisId: string } | null;
	findingOverlay: { finding: Finding; allFindings: Finding[]; allConnections: Connection[] } | null;
	drawerBackStack: DrawerBackEntry[];
	activeAgentId: AgentId | null;

	pendingThesisId: string | null;
	pendingFindingId: string | null;
	pendingAgentId: string | null;

	sidebarCollapsed: boolean;
	mobileTab: RouteTab;
	graphFilters: GraphFilterState;
	focusedNodeId: string | null;
	graphFocusNonce: number;

	highlightedThesisId: string | null;
	selectedGraphThesisId: string | null;

	toggleSidebar: () => void;
	setTasks: (tasks: TaskSummary[]) => void;
	setDemoEntries: (entries: DemoRunIndexEntry[]) => void;
	selectTask: (taskId: string, options?: { replay?: boolean; replaceURL?: boolean }) => void;
	deselectTask: () => void;
	setReplayMode: (enabled: boolean) => void;
	setReplayCursor: (cursor: ReplayDeepLink | null) => void;
	setMobileTab: (tab: RouteTab) => void;
	setGraphFilters: (filters: Partial<GraphFilterState>) => void;
	setFocusedNodeId: (nodeId: string | null) => void;
	validateFocusAndFilters: (valid: ValidGraphEntities) => void;
	clearInvalidFocus: (valid: Pick<ValidGraphEntities, "findingIds" | "thesisIds">) => void;
	setArchivedState: (state: TaskState | null) => void;
	setActiveGraphState: (state: ThesisGraphState | null) => void;
	setAgentMeta: (meta: AgentMeta[]) => void;
	setError: (error: string | null) => void;
	setHighlightedThesis: (thesisId: string | null) => void;
	setSelectedGraphThesis: (thesisId: string | null) => void;
	focusThesisOnGraph: (thesisId: string) => void;
	focusFindingOnGraph: (findingId: string) => void;
	openThesis: (taskId: string, thesisId: string, options?: DrawerNavOptions) => void;
	closeThesis: () => void;
	openFinding: (
		finding: Finding,
		allFindings: Finding[],
		allConnections: Connection[],
		options?: DrawerNavOptions,
	) => void;
	navigateToFinding: (finding: Finding) => void;
	goBackDrawer: () => void;
	closeFinding: () => void;
	setActiveAgentId: (agentId: AgentId | null, options?: DrawerNavOptions) => void;
	clearPendingDeepLinks: (which?: { thesis?: boolean; finding?: boolean; agent?: boolean; focus?: boolean }) => void;
	applyRouteState: (route: RouteState) => void;
	getCurrentRouteState: () => RouteState;
	syncCurrentURL: (replace?: boolean) => void;

	createTask: (prompt: string, selectedAgents?: string[]) => Promise<void>;
	loadArchivedState: (taskId: string, signal?: AbortSignal) => Promise<void>;
}

function buildRouteStateFromStore(state: AppState): RouteState {
	if (!state.selectedTaskId) return { taskId: null };

	const route: RouteState = { taskId: state.selectedTaskId };

	if (state.replayMode) {
		route.mode = "replay";
		const cursor = state.replayCursor ?? state.replayDeepLink;
		if (cursor?.step !== undefined) {
			route.step = cursor.step;
		} else if (cursor?.round !== undefined) {
			route.round = cursor.round;
		}
		if (cursor?.speed !== undefined && cursor.speed !== DEFAULT_REPLAY_SPEED) {
			route.speed = cursor.speed;
		}
	}

	const thesisId = state.thesisOverlay?.thesisId ?? state.pendingThesisId;
	if (thesisId) route.thesis = thesisId;

	const findingId = state.findingOverlay?.finding.id ?? state.pendingFindingId;
	if (findingId) route.finding = findingId;

	const focusId = state.focusedNodeId ?? (state.selectedGraphThesisId ? `thesis:${state.selectedGraphThesisId}` : null);
	if (focusId) route.focus = focusId;

	const agentId = state.activeAgentId ?? state.pendingAgentId;
	if (agentId) route.agent = agentId;

	if (state.mobileTab === "graph") route.tab = "graph";

	if (state.graphFilters.relationships.length > 0) route.rel = state.graphFilters.relationships;
	if (state.graphFilters.connectedOnly) route.linked = true;
	if (state.graphFilters.round !== null) {
		route.r = state.graphFilters.round;
		if (state.graphFilters.roundMode === "cumulative") route.rm = "cumulative";
	}
	if (state.graphFilters.hiddenAgents.length > 0) route.hide = state.graphFilters.hiddenAgents;
	const trimmedQuery = state.graphFilters.searchQuery.trim();
	if (trimmedQuery) route.q = trimmedQuery;

	return route;
}

const initialRoute = parseRouteState();
const initialPending = resolvePendingOverlayIds(initialRoute);
let archivedLoadSeq = 0;
let tasksVersion = 0;

export const useAppStore = create<AppState>((set, get) => ({
	tasks: [],
	demoEntries: [],
	selectedTaskId: initialRoute.taskId,
	isInvalidTaskPath: Boolean(initialRoute.isInvalidTaskPath),
	archivedState: null,
	archivedLoading: false,
	archivedError: null,
	activeGraphState: null,
	replayMode: IS_DEMO_MODE && initialRoute.mode === "replay",
	replayDeepLink: IS_DEMO_MODE ? routeToReplayDeepLink(initialRoute) : null,
	replayCursor: null,
	creating: false,
	error: null,
	agentMeta: [],
	thesisOverlay: null,
	findingOverlay: null,
	drawerBackStack: [],
	activeAgentId: null,
	pendingThesisId: initialPending.pendingThesisId,
	pendingFindingId: initialPending.pendingFindingId,
	pendingAgentId: initialPending.pendingAgentId,
	sidebarCollapsed: false,
	mobileTab: initialRoute.tab ?? "summary",
	graphFilters: routeToGraphFilters(initialRoute),
	focusedNodeId: initialRoute.focus ?? null,
	graphFocusNonce: 0,
	highlightedThesisId: null,
	selectedGraphThesisId: extractThesisFromFocus(initialRoute.focus),

	toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
	setTasks: (tasks) => {
		tasksVersion++;
		set({ tasks });
	},
	setDemoEntries: (demoEntries) => set({ demoEntries }),

	getCurrentRouteState: () => buildRouteStateFromStore(get()),

	syncCurrentURL: (replace = true) => {
		syncRouteState(buildRouteStateFromStore(get()), replace);
	},

	selectTask: (taskId, options) => {
		const current = get();
		const hasExplicitReplay = options?.replay !== undefined;
		const nextReplay = options?.replay ?? false;

		if (taskId === current.selectedTaskId) {
			if (hasExplicitReplay && nextReplay !== current.replayMode) {
				set({
					...RESET_OVERLAY_STATE,
					replayMode: nextReplay,
					replayDeepLink: null,
					replayCursor: null,
					graphFilters: { ...DEFAULT_GRAPH_FILTERS },
					highlightedThesisId: null,
					selectedGraphThesisId: null,
					focusedNodeId: null,
				});
				get().syncCurrentURL(options?.replaceURL ?? true);
			}
			return;
		}

		// Preserve deep-linked query state when normalizing an initial task alias (e.g. demo UUID -> slug)
		if (options?.replaceURL && !hasExplicitReplay && current.selectedTaskId && !current.archivedState) {
			set({ selectedTaskId: taskId, isInvalidTaskPath: false });
			get().syncCurrentURL(true);
			return;
		}

		archivedLoadSeq++;
		set({
			...RESET_TASK_STATE,
			selectedTaskId: taskId,
			replayMode: nextReplay,
		});
		get().syncCurrentURL(options?.replaceURL ?? false);
	},

	deselectTask: () => {
		archivedLoadSeq++;
		set({
			...RESET_TASK_STATE,
			selectedTaskId: null,
		});
		syncRouteState({ taskId: null }, false);
	},

	setReplayMode: (enabled) => {
		const current = get();
		set({
			...RESET_OVERLAY_STATE,
			replayMode: enabled,
			replayDeepLink: enabled ? current.replayDeepLink : null,
			replayCursor: null,
			graphFilters: { ...DEFAULT_GRAPH_FILTERS },
			highlightedThesisId: null,
			selectedGraphThesisId: null,
			focusedNodeId: null,
		});
		get().syncCurrentURL(true);
	},

	setReplayCursor: (cursor) => {
		const prev = get().replayCursor;
		if (prev?.step === cursor?.step && prev?.round === cursor?.round && prev?.speed === cursor?.speed) {
			return;
		}
		set({ replayCursor: cursor });
		get().syncCurrentURL(true);
	},

	setMobileTab: (tab) => {
		if (get().mobileTab === tab) return;
		set({ mobileTab: tab });
		get().syncCurrentURL(true);
	},

	setGraphFilters: (partial) => {
		const next: GraphFilterState = {
			...get().graphFilters,
			...partial,
		};
		if (filtersEqual(get().graphFilters, next)) return;
		set({ graphFilters: next });
		get().syncCurrentURL(true);
	},

	setFocusedNodeId: (nodeId) => {
		if (get().focusedNodeId === nodeId) return;
		set({
			focusedNodeId: nodeId,
			selectedGraphThesisId: extractThesisFromFocus(nodeId ?? undefined),
		});
		get().syncCurrentURL(true);
	},

	validateFocusAndFilters: (valid) => {
		const state = get();
		if (state.replayMode) return;
		if (valid.findingIds.size === 0 && valid.thesisIds.size === 0) return;

		const { focusedNodeId: nextFocusedNodeId, selectedGraphThesisId: nextSelectedGraphThesisId } = computeValidFocus(
			state,
			valid,
		);

		const nextHiddenAgents = state.graphFilters.hiddenAgents.filter((id) => valid.agentIds.has(id));
		const invalidRound =
			state.graphFilters.round !== null &&
			valid.availableRounds.length > 0 &&
			!valid.availableRounds.includes(state.graphFilters.round);
		const nextRound = invalidRound ? null : state.graphFilters.round;
		const nextRoundMode = invalidRound ? "exact" : state.graphFilters.roundMode;

		const nextGraphFilters: GraphFilterState = {
			...state.graphFilters,
			hiddenAgents: nextHiddenAgents,
			round: nextRound,
			roundMode: nextRoundMode,
		};

		const changed =
			nextFocusedNodeId !== state.focusedNodeId ||
			nextSelectedGraphThesisId !== state.selectedGraphThesisId ||
			!filtersEqual(state.graphFilters, nextGraphFilters);

		if (!changed) return;

		set({
			focusedNodeId: nextFocusedNodeId,
			selectedGraphThesisId: nextSelectedGraphThesisId,
			graphFilters: nextGraphFilters,
		});
		get().syncCurrentURL(true);
	},

	clearInvalidFocus: (valid) => {
		const state = get();
		const { focusedNodeId: nextFocusedNodeId, selectedGraphThesisId: nextSelectedGraphThesisId } = computeValidFocus(
			state,
			valid,
		);
		if (nextFocusedNodeId === state.focusedNodeId && nextSelectedGraphThesisId === state.selectedGraphThesisId) {
			return;
		}
		set({
			focusedNodeId: nextFocusedNodeId,
			selectedGraphThesisId: nextSelectedGraphThesisId,
		});
		get().syncCurrentURL(true);
	},

	setArchivedState: (state) => {
		archivedLoadSeq++;
		set({ archivedState: state, archivedLoading: false, archivedError: null });
	},
	setActiveGraphState: (activeGraphState) => {
		const prev = get().activeGraphState;
		if (prev === activeGraphState) return;
		if (
			prev &&
			activeGraphState &&
			prev.findings === activeGraphState.findings &&
			prev.connections === activeGraphState.connections &&
			prev.theses === activeGraphState.theses
		) {
			return;
		}
		set({ activeGraphState });
	},

	setAgentMeta: (meta) => {
		const current = get().agentMeta;
		if (
			current.length === meta.length &&
			current.every((c, i) => c.id === meta[i].id && c.color === meta[i].color && c.label === meta[i].label)
		) {
			return;
		}
		set({ agentMeta: meta });
	},

	setError: (error) => set({ error }),

	setHighlightedThesis: (thesisId) => set({ highlightedThesisId: thesisId }),

	setSelectedGraphThesis: (thesisId) => {
		const next = get().selectedGraphThesisId === thesisId ? null : thesisId;
		set({
			selectedGraphThesisId: next,
			focusedNodeId: next ? `thesis:${next}` : null,
			highlightedThesisId: null,
		});
		get().syncCurrentURL(true);
	},

	focusThesisOnGraph: (thesisId) => {
		set((s) => ({
			...RESET_OVERLAY_STATE,
			selectedGraphThesisId: thesisId,
			focusedNodeId: `thesis:${thesisId}`,
			graphFocusNonce: s.graphFocusNonce + 1,
			highlightedThesisId: null,
			mobileTab: isMobileViewport() ? "graph" : s.mobileTab,
		}));
		get().syncCurrentURL(true);
	},

	focusFindingOnGraph: (findingId) => {
		set((s) => ({
			...RESET_OVERLAY_STATE,
			selectedGraphThesisId: null,
			focusedNodeId: findingId,
			graphFocusNonce: s.graphFocusNonce + 1,
			highlightedThesisId: null,
			mobileTab: isMobileViewport() ? "graph" : s.mobileTab,
		}));
		get().syncCurrentURL(true);
	},

	openThesis: (taskId, thesisId, options) => {
		const state = get();
		const isSameThesis = state.thesisOverlay?.taskId === taskId && state.thesisOverlay?.thesisId === thesisId;
		const nextStack = options?.pushParent
			? pushBackEntry(
					state.drawerBackStack,
					isSameThesis ? null : getCurrentDrawerBackEntry(state, options.parentLabel),
				)
			: [];
		set({
			...RESET_OVERLAY_STATE,
			drawerBackStack: nextStack,
			thesisOverlay: { taskId, thesisId },
		});
		get().syncCurrentURL(true);
	},

	closeThesis: () => {
		set({ thesisOverlay: null, pendingThesisId: null, drawerBackStack: [] });
		get().syncCurrentURL(true);
	},

	openFinding: (finding, allFindings, allConnections, options) => {
		const state = get();
		const isSameFinding = state.findingOverlay?.finding.id === finding.id;
		const nextStack = options?.pushParent
			? pushBackEntry(
					state.drawerBackStack,
					isSameFinding ? null : getCurrentDrawerBackEntry(state, options.parentLabel),
				)
			: [];
		set({
			...RESET_OVERLAY_STATE,
			drawerBackStack: nextStack,
			findingOverlay: { finding, allFindings, allConnections },
		});
		get().syncCurrentURL(true);
	},

	navigateToFinding: (finding) => {
		const state = get();
		if (!state.findingOverlay || state.findingOverlay.finding.id === finding.id) return;
		const liveGraph = state.replayMode ? state.activeGraphState : (state.activeGraphState ?? state.archivedState);
		const useLiveGraph = Boolean(
			liveGraph &&
				(liveGraph.findings.some((f) => f.id === finding.id) ||
					liveGraph.findings.some((f) => f.id === state.findingOverlay?.finding.id)),
		);
		const allFindings = useLiveGraph && liveGraph ? liveGraph.findings : state.findingOverlay.allFindings;
		const allConnections = useLiveGraph && liveGraph ? liveGraph.connections : state.findingOverlay.allConnections;
		const nextStack = pushBackEntry(state.drawerBackStack, {
			kind: "finding",
			finding: state.findingOverlay.finding,
			allFindings,
			allConnections,
			label: formatFindingBackLabel(state.findingOverlay.finding, allFindings),
		});
		set({
			drawerBackStack: nextStack,
			findingOverlay: { finding, allFindings, allConnections },
		});
		get().syncCurrentURL(true);
	},

	goBackDrawer: () => {
		const state = get();
		if (state.drawerBackStack.length === 0) return;
		const nextStack = state.drawerBackStack.slice(0, -1);
		const target = state.drawerBackStack[state.drawerBackStack.length - 1];

		if (target.kind === "thesis") {
			set({
				...RESET_OVERLAY_STATE,
				thesisOverlay: { taskId: target.taskId, thesisId: target.thesisId },
				drawerBackStack: nextStack,
			});
		} else if (target.kind === "finding") {
			set({
				...RESET_OVERLAY_STATE,
				findingOverlay: {
					finding: target.finding,
					allFindings: target.allFindings,
					allConnections: target.allConnections,
				},
				drawerBackStack: nextStack,
			});
		} else {
			set({
				...RESET_OVERLAY_STATE,
				activeAgentId: target.agentId,
				drawerBackStack: nextStack,
			});
		}
		get().syncCurrentURL(true);
	},

	closeFinding: () => {
		set({ findingOverlay: null, drawerBackStack: [], pendingFindingId: null });
		get().syncCurrentURL(true);
	},

	setActiveAgentId: (agentId, options) => {
		const state = get();
		if (agentId === null) {
			if (state.activeAgentId === null && state.pendingAgentId === null && state.drawerBackStack.length === 0) {
				return;
			}
			set({ activeAgentId: null, pendingAgentId: null, drawerBackStack: [] });
			get().syncCurrentURL(true);
			return;
		}
		if (
			state.activeAgentId === agentId &&
			state.pendingAgentId === null &&
			(options?.pushParent || state.drawerBackStack.length === 0)
		) {
			return;
		}
		const nextStack = options?.pushParent
			? pushBackEntry(
					state.drawerBackStack,
					state.activeAgentId === agentId ? null : getCurrentDrawerBackEntry(state, options.parentLabel),
				)
			: [];
		set({
			...RESET_OVERLAY_STATE,
			activeAgentId: agentId,
			drawerBackStack: nextStack,
		});
		get().syncCurrentURL(true);
	},

	clearPendingDeepLinks: (which) => {
		const prev = get();
		const nextThesis = !which || which.thesis ? null : prev.pendingThesisId;
		const nextFinding = !which || which.finding ? null : prev.pendingFindingId;
		const nextAgent = !which || which.agent ? null : prev.pendingAgentId;
		const clearFocus = Boolean(which?.focus);
		const nextFocusedNodeId = clearFocus ? null : prev.focusedNodeId;
		const nextSelectedGraphThesisId = clearFocus ? null : prev.selectedGraphThesisId;
		if (
			nextThesis === prev.pendingThesisId &&
			nextFinding === prev.pendingFindingId &&
			nextAgent === prev.pendingAgentId &&
			nextFocusedNodeId === prev.focusedNodeId &&
			nextSelectedGraphThesisId === prev.selectedGraphThesisId
		) {
			return;
		}
		set({
			pendingThesisId: nextThesis,
			pendingFindingId: nextFinding,
			pendingAgentId: nextAgent,
			focusedNodeId: nextFocusedNodeId,
			selectedGraphThesisId: nextSelectedGraphThesisId,
		});
		get().syncCurrentURL(true);
	},

	applyRouteState: (route) => {
		const current = get();
		let resolvedTaskId = route.taskId;
		let normalizedDemoAlias = false;
		if (IS_DEMO_MODE && route.taskId) {
			const aliasMatch = current.demoEntries.find((entry) => entry.metadata.taskId === route.taskId);
			if (aliasMatch && aliasMatch.id !== route.taskId) {
				resolvedTaskId = aliasMatch.id;
				normalizedDemoAlias = true;
			}
		}

		const sameTask = resolvedTaskId === current.selectedTaskId;
		const pending = resolvePendingOverlayIds(route);
		const nextReplayMode = IS_DEMO_MODE && route.mode === "replay";
		if (!sameTask) {
			archivedLoadSeq++;
		}
		set({
			...RESET_OVERLAY_STATE,
			selectedTaskId: resolvedTaskId,
			isInvalidTaskPath: Boolean(route.isInvalidTaskPath),
			archivedState: sameTask ? current.archivedState : null,
			archivedLoading: sameTask ? current.archivedLoading : false,
			archivedError: sameTask ? current.archivedError : null,
			activeGraphState: sameTask ? current.activeGraphState : null,
			agentMeta: sameTask ? current.agentMeta : [],
			replayMode: nextReplayMode,
			replayDeepLink: IS_DEMO_MODE ? routeToReplayDeepLink(route) : null,
			replayCursor: null,
			pendingThesisId: pending.pendingThesisId,
			pendingFindingId: pending.pendingFindingId,
			pendingAgentId: pending.pendingAgentId,
			error: null,
			mobileTab: route.tab ?? "summary",
			graphFilters: routeToGraphFilters(route),
			focusedNodeId: route.focus ?? null,
			highlightedThesisId: null,
			selectedGraphThesisId: extractThesisFromFocus(route.focus),
		});
		if (sameTask && current.archivedState && !nextReplayMode) {
			get().validateFocusAndFilters(extractValidEntitiesFromState(current.archivedState));
		}
		if (normalizedDemoAlias || (nextReplayMode && route.speed === DEFAULT_REPLAY_SPEED)) {
			get().syncCurrentURL(true);
		}
	},

	createTask: async (prompt, selectedAgents?) => {
		if (IS_DEMO_MODE || get().creating) return;
		const taskIdAtStart = get().selectedTaskId;
		set({ creating: true, error: null });
		try {
			const { taskId } = await dataCreateTask(prompt, selectedAgents);
			const syntheticTask: TaskSummary = {
				taskId,
				prompt,
				title: prompt.slice(0, 80),
				selectedAgents: selectedAgents ?? [],
				status: "queued",
				startedAt: new Date().toISOString(),
				completedAt: null,
			};
			const current = get();
			const nextTasks = current.tasks.some((t) => t.taskId === taskId)
				? current.tasks
				: [syntheticTask, ...current.tasks];
			const userNavigatedAway = current.selectedTaskId !== taskIdAtStart;

			tasksVersion++;
			if (userNavigatedAway) {
				set({ tasks: nextTasks });
			} else {
				archivedLoadSeq++;
				set({
					...RESET_TASK_STATE,
					selectedTaskId: taskId,
					sidebarCollapsed: true,
					tasks: nextTasks,
				});
				get().syncCurrentURL(false);
			}

			const refreshVersion = tasksVersion;
			listTasks()
				.then((fetched) => {
					if (tasksVersion !== refreshVersion) return;
					const latest = get().tasks;
					const merged = fetched.some((t) => t.taskId === taskId)
						? fetched
						: [latest.find((t) => t.taskId === taskId) ?? syntheticTask, ...fetched];
					set({ tasks: merged });
				})
				.catch(() => {
					// Background refresh failure is non-fatal; SSE will reconcile
				});
		} catch (e) {
			const message = e instanceof Error ? e.message : "Failed to create task. Is the API server running?";
			set({ error: message });
		} finally {
			set({ creating: false });
		}
	},

	loadArchivedState: async (taskId, signal?) => {
		const seq = ++archivedLoadSeq;
		set({ archivedLoading: true, archivedError: null });
		try {
			const state = await loadTaskState(taskId, signal);
			if (seq !== archivedLoadSeq || get().selectedTaskId !== taskId) return;
			set({ archivedState: state, archivedLoading: false, archivedError: null });
			if (!get().replayMode) {
				get().validateFocusAndFilters(extractValidEntitiesFromState(state));
			}
		} catch (e) {
			if (isAbortError(e, signal)) {
				if (seq === archivedLoadSeq && get().selectedTaskId === taskId) {
					set({ archivedLoading: false });
				}
				return;
			}
			if (seq !== archivedLoadSeq || get().selectedTaskId !== taskId) return;
			const message = e instanceof Error ? e.message : "Failed to load task details";
			set({ archivedState: null, archivedLoading: false, archivedError: message });
		}
	},
}));

if (
	IS_DEMO_MODE &&
	initialRoute.taskId &&
	initialRoute.mode === "replay" &&
	initialRoute.speed === DEFAULT_REPLAY_SPEED
) {
	useAppStore.getState().syncCurrentURL(true);
}
