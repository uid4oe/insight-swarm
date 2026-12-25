import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
	DEFAULT_REPLAY_SPEED,
	type ReplayController,
	type ReplayInitialOptions,
	type ReplaySpeed,
	resolveRoundIndex,
	useReplayController,
} from "../../hooks/useReplayController";
import { useTaskSSE } from "../../hooks/useTaskSSE";
import { getAgentLabel } from "../../lib/agents";
import { isAbortError } from "../../lib/api";
import { IS_DEMO_MODE } from "../../lib/config";
import { loadTaskSummary } from "../../lib/data-source";
import {
	hasOpenModalOrMenu,
	isComposingEvent,
	isRangeInputTarget,
	isSpaceInteractiveTarget,
	isTypingTarget,
} from "../../lib/dom";
import { buildRouteURL } from "../../lib/router";
import type { SSEState } from "../../lib/sse-reducer";
import { type DrawerNavOptions, useAppStore } from "../../lib/store";
import { showToast } from "../../lib/toast";
import type {
	ActivityEntry,
	AgentId,
	AgentMeta,
	AgentStatus,
	Connection,
	Finding,
	InvestmentThesis,
	RoundState,
	StructuredSummary,
	TaskState,
	TaskStatus,
} from "../../lib/types";
import { DrawerErrorFallback } from "../common/DrawerErrorFallback";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { PlayIcon } from "../common/Icons";
import type { GraphFilterSnapshot } from "../graph/KnowledgeGraph";
import { TaskSummary } from "../summary/TaskSummary";
import { inferAgentPhase, TaskHeader } from "./TaskHeader";
import {
	GraphErrorFallback,
	GraphFallback,
	getMobileTabPanelProps,
	LazyKnowledgeGraph,
	MobileTabBar,
	preloadKnowledgeGraph,
	useIsDesktopSplit,
} from "./TaskViewShared";

const RunningView = lazy(() => import("./RunningView").then((m) => ({ default: m.RunningView })));
const TaskLaunchView = lazy(() => import("./TaskLaunchOverlay").then((m) => ({ default: m.TaskLaunchView })));
const ReplayControlsBar = lazy(() => import("./ReplayControlsBar").then((m) => ({ default: m.ReplayControlsBar })));
const AgentDetail = lazy(() => import("../agent/AgentDetail").then((m) => ({ default: m.AgentDetail })));
const FollowupChat = lazy(() => import("../followup/FollowupChat").then((m) => ({ default: m.FollowupChat })));

const EMPTY_AGENTS: AgentMeta[] = [];
const EMPTY_AGENT_STATUSES: AgentStatus[] = [];
const EMPTY_FINDINGS: Finding[] = [];
const EMPTY_CONNECTIONS: Connection[] = [];
const EMPTY_THESES: InvestmentThesis[] = [];
const EMPTY_ACTIVITY: ActivityEntry[] = [];

interface DerivedState {
	roundState: RoundState | null;
	agents: AgentStatus[];
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	activity: ActivityEntry[];
	status: TaskStatus;
	agentMeta: AgentMeta[];
}

function ViewLoadingFallback({ label = "Loading view..." }: { label?: string }) {
	return (
		<div role="status" className="flex flex-1 flex-col items-center justify-center gap-3">
			<span className="spinner-lg" aria-hidden="true" />
			<span className="text-[12px] text-text-tertiary">{label}</span>
		</div>
	);
}

function ReplayBarFallback() {
	return <div className="h-[74px] shrink-0 border-b border-border/70 bg-panel/90 animate-shimmer" />;
}

function FollowupFallback() {
	return <div className="h-[58px] shrink-0 border-t border-border bg-panel/75" />;
}

// ── Failed / Cancelled Empty Views ─────────────────────────────────────────

function FailedEmptyView() {
	return (
		<div className="flex flex-1 items-center justify-center p-8 sm:p-16 animate-fade-in">
			<div className="flex max-w-sm flex-col items-center gap-4 text-center">
				<div className="icon-circle-error animate-scale-in">
					<svg
						aria-hidden="true"
						width="20"
						height="20"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<line x1="18" y1="6" x2="6" y2="18" />
						<line x1="6" y1="6" x2="18" y2="18" />
					</svg>
				</div>
				<div>
					<h2 className="text-[14px] font-medium text-error">Analysis Failed</h2>
					<p className="mt-1.5 text-[13px] text-text-tertiary">
						This analysis encountered an error before producing results. Check the server logs for details.
					</p>
				</div>
			</div>
		</div>
	);
}

function CancelledEmptyView() {
	return (
		<div className="flex flex-1 items-center justify-center p-8 sm:p-16 animate-fade-in">
			<div className="flex max-w-sm flex-col items-center gap-4 text-center">
				<div className="flex h-12 w-12 items-center justify-center rounded-full border border-border-light bg-surface text-text-tertiary animate-scale-in">
					<svg
						aria-hidden="true"
						width="18"
						height="18"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<rect x="6" y="6" width="12" height="12" rx="2" />
					</svg>
				</div>
				<div>
					<h2 className="text-[14px] font-medium text-text-primary">Analysis Cancelled</h2>
					<p className="mt-1.5 text-[13px] text-text-tertiary">
						This analysis was stopped before any findings were produced.
					</p>
				</div>
			</div>
		</div>
	);
}

// ── Completed Task View (responsive mobile tabs + desktop split) ───────────

interface CompletedViewProps {
	taskId: string;
	justCompleted: boolean;
	graphLoading?: boolean;
	archivedState: TaskState | null;
	loadedSummary: StructuredSummary | null;
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	agentMeta: AgentMeta[];
	hiddenAgents: Set<string>;
	initialGraphFilters: Partial<GraphFilterSnapshot>;
	onGraphFiltersChange: (filters: GraphFilterSnapshot) => void;
	focusedNodeId: string | null;
	onClearFocusNode: () => void;
	mobileTab: "summary" | "graph";
	onChangeMobileTab: (tab: "summary" | "graph") => void;
	onSummaryLoaded: (summary: StructuredSummary | null) => void;
	onOpenThesis: (thesisId: string) => void;
	onOpenFindingById: (findingId: string) => void;
	onFocusThesisOnGraph: (thesisId: string) => void;
	onOpenAgent: (agentId: AgentId) => void;
	onToggleAgent: (agentId: AgentId) => void;
	onResetHiddenAgents: () => void;
}

function CompletedView({
	taskId,
	justCompleted,
	graphLoading = false,
	archivedState,
	loadedSummary,
	findings,
	connections,
	theses,
	agentMeta,
	hiddenAgents,
	initialGraphFilters,
	onGraphFiltersChange,
	focusedNodeId,
	onClearFocusNode,
	mobileTab,
	onChangeMobileTab,
	onSummaryLoaded,
	onOpenThesis,
	onOpenFindingById,
	onFocusThesisOnGraph,
	onOpenAgent,
	onToggleAgent,
	onResetHiddenAgents,
}: CompletedViewProps) {
	const tabIdPrefix = useId();
	const isDesktop = useIsDesktopSplit();

	return (
		<div
			key="completed"
			className={`flex min-h-0 flex-1 flex-col lg:flex-row ${justCompleted ? "animate-layout-enter" : ""}`}
		>
			{!isDesktop && (
				<MobileTabBar
					idPrefix={tabIdPrefix}
					activeTab={mobileTab}
					onSelect={onChangeMobileTab}
					options={[
						{ id: "summary", label: "Executive Summary" },
						{ id: "graph", label: "Knowledge Graph", count: graphLoading ? undefined : findings.length },
					]}
				/>
			)}

			{/* Summary + Collapsible Follow-up — left 40% on desktop */}
			<div
				{...getMobileTabPanelProps(tabIdPrefix, "summary", isDesktop)}
				className={`${mobileTab === "summary" ? "flex" : "hidden"} lg:flex min-h-0 flex-1 flex-col border-border lg:w-2/5 lg:flex-none lg:shrink-0 lg:border-r ${
					justCompleted ? "animate-slide-in-bottom" : ""
				}`}
			>
				<div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-5 sm:px-6">
					<TaskSummary
						taskId={taskId}
						status="completed"
						taskState={archivedState}
						agentMeta={agentMeta}
						theses={theses}
						onOpenThesis={onOpenThesis}
						onOpenFinding={onOpenFindingById}
						onOpenAgent={onOpenAgent}
						onFocusThesisOnGraph={onFocusThesisOnGraph}
						onSummaryLoaded={onSummaryLoaded}
					/>
				</div>
				<ErrorBoundary
					resetKey={taskId}
					fallback={(err, reset) => (
						<div
							role="alert"
							className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-panel/80 px-4 py-3 text-[12px]"
						>
							<div className="min-w-0 flex-1">
								<p className="font-medium text-error">Unable to load follow-up Q&amp;A</p>
								<p className="truncate text-text-tertiary">{err.message || "An unexpected error occurred."}</p>
							</div>
							<button type="button" onClick={reset} className="btn-ghost h-8 shrink-0 px-3 py-0 text-[11.5px]">
								Retry
							</button>
						</div>
					)}
				>
					<Suspense fallback={<FollowupFallback />}>
						<FollowupChat
							key={taskId}
							taskId={taskId}
							taskState={archivedState}
							summary={loadedSummary}
							onOpenThesis={onOpenThesis}
							onOpenFinding={onOpenFindingById}
						/>
					</Suspense>
				</ErrorBoundary>
			</div>

			{/* Graph — right 60% on desktop */}
			<div
				{...getMobileTabPanelProps(tabIdPrefix, "graph", isDesktop)}
				className={`${mobileTab === "graph" ? "flex" : "hidden"} lg:flex min-h-0 flex-1 flex-col overflow-hidden px-3 py-3 sm:px-5 sm:py-4 lg:w-3/5 lg:flex-none`}
			>
				{graphLoading ? (
					<GraphFallback />
				) : findings.length === 0 ? (
					<div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-3 rounded-md border border-border/50 bg-graph-bg px-6 text-center">
						<div className="flex h-10 w-10 items-center justify-center rounded-full border border-border-light bg-surface text-text-tertiary">
							<svg
								aria-hidden="true"
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.8"
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<circle cx="6" cy="12" r="2.5" />
								<circle cx="18" cy="6" r="2.5" />
								<circle cx="18" cy="18" r="2.5" />
								<line x1="8.2" y1="10.9" x2="15.8" y2="7.1" />
								<line x1="8.2" y1="13.1" x2="15.8" y2="16.9" />
							</svg>
						</div>
						<p className="text-[13px] text-text-tertiary">No findings were recorded for this analysis</p>
					</div>
				) : (
					<ErrorBoundary
						resetKey={taskId}
						fallback={(err, reset) => <GraphErrorFallback error={err} onRetry={reset} />}
					>
						<Suspense fallback={<GraphFallback />}>
							<LazyKnowledgeGraph
								key={taskId}
								findings={findings}
								connections={connections}
								theses={theses}
								agentMeta={agentMeta}
								hiddenAgents={hiddenAgents}
								initialFilters={initialGraphFilters}
								onFiltersChange={onGraphFiltersChange}
								focusedNodeId={focusedNodeId}
								onClearFocusNode={onClearFocusNode}
								onOpenThesis={onOpenThesis}
								onOpenFinding={onOpenFindingById}
								onOpenAgent={onOpenAgent}
								onToggleAgent={onToggleAgent}
								onResetHiddenAgents={onResetHiddenAgents}
							/>
						</Suspense>
					</ErrorBoundary>
				)}
			</div>
		</div>
	);
}

// ── Main TaskView ──────────────────────────────────────────────────────────

interface Props {
	taskId: string;
	title: string;
	prompt: string;
	taskStatus?: TaskStatus;
	isRunning: boolean;
	archivedState: TaskState | null;
	archivedError: string | null;
	startedAt: string | null;
	completedAt: string | null;
	replayMode: boolean;
	onToggleReplay: () => void;
	onExitReplay: () => void;
	onRetryArchived: () => void;
	onOpenThesis: (thesisId: string, options?: DrawerNavOptions) => void;
	onOpenFinding: (
		finding: Finding,
		allFindings: Finding[],
		allConnections: Connection[],
		options?: DrawerNavOptions,
	) => void;
	onOpenMobileMenu?: () => void;
	onOpenShortcuts?: () => void;
}

export function TaskView({
	taskId,
	title,
	prompt,
	taskStatus = "completed",
	isRunning,
	archivedState,
	archivedError,
	startedAt,
	completedAt,
	replayMode,
	onToggleReplay,
	onExitReplay,
	onRetryArchived,
	onOpenThesis,
	onOpenFinding,
	onOpenMobileMenu,
	onOpenShortcuts,
}: Props) {
	const mobileTab = useAppStore((s) => s.mobileTab);
	const setMobileTab = useAppStore((s) => s.setMobileTab);
	const graphFilters = useAppStore((s) => s.graphFilters);
	const setGraphFilters = useAppStore((s) => s.setGraphFilters);
	const focusedNodeId = useAppStore((s) => s.focusedNodeId);
	const setFocusedNodeId = useAppStore((s) => s.setFocusedNodeId);
	const selectedGraphThesisId = useAppStore((s) => s.selectedGraphThesisId);
	const setSelectedGraphThesis = useAppStore((s) => s.setSelectedGraphThesis);
	const clearInvalidFocus = useAppStore((s) => s.clearInvalidFocus);
	const focusThesisOnGraph = useAppStore((s) => s.focusThesisOnGraph);
	const activeAgentId = useAppStore((s) => s.activeAgentId);
	const setActiveAgentId = useAppStore((s) => s.setActiveAgentId);
	const drawerBackStack = useAppStore((s) => s.drawerBackStack);
	const goBackDrawer = useAppStore((s) => s.goBackDrawer);
	const pendingAgentId = useAppStore((s) => s.pendingAgentId);
	const clearPendingDeepLinks = useAppStore((s) => s.clearPendingDeepLinks);
	const replayDeepLink = useAppStore((s) => s.replayDeepLink);
	const setReplayCursor = useAppStore((s) => s.setReplayCursor);
	const setAgentMetaInStore = useAppStore((s) => s.setAgentMeta);
	const setActiveGraphState = useAppStore((s) => s.setActiveGraphState);

	const [replayRetryState, setReplayRetryState] = useState<"idle" | "resetting" | "awaiting_load">("idle");

	const replayInitialOptions = useMemo<ReplayInitialOptions | undefined>(() => {
		if (!replayDeepLink) return undefined;
		const hasExplicitFrame = replayDeepLink.step !== undefined || replayDeepLink.round !== undefined;
		return {
			step: replayDeepLink.step,
			round: replayDeepLink.round,
			speed: replayDeepLink.speed,
			autoPlay: !hasExplicitFrame,
		};
	}, [replayDeepLink]);

	const sseState = useTaskSSE(taskId, isRunning && !replayMode);
	const replay = useReplayController(
		taskId,
		IS_DEMO_MODE && replayMode && replayRetryState !== "resetting",
		replayInitialOptions,
	);
	const [scopedSummary, setScopedSummary] = useState<{ taskId: string; summary: StructuredSummary } | null>(null);
	const loadedSummary = scopedSummary?.taskId === taskId ? scopedSummary.summary : null;

	const handleSummaryLoaded = useCallback(
		(summary: StructuredSummary | null) => {
			setScopedSummary(summary ? { taskId, summary } : null);
		},
		[taskId],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset retry phase when switching task or exiting replay
	useEffect(() => {
		setReplayRetryState("idle");
	}, [taskId, replayMode]);

	useEffect(() => {
		if (replayRetryState === "resetting") {
			setReplayRetryState("awaiting_load");
			return;
		}
		if (replayRetryState === "awaiting_load" && (replay.loading || replay.error !== null || replay.totalEvents > 0)) {
			setReplayRetryState("idle");
		}
	}, [replayRetryState, replay.loading, replay.error, replay.totalEvents]);

	const handleRetryReplay = useCallback(() => {
		setReplayRetryState("resetting");
	}, []);

	const hiddenAgents = useMemo(() => new Set(graphFilters.hiddenAgents), [graphFilters.hiddenAgents]);

	const initialGraphFilters = useMemo<Partial<GraphFilterSnapshot>>(
		() => ({
			connectedOnly: graphFilters.connectedOnly,
			selectedRound: graphFilters.round,
			roundMode: graphFilters.roundMode,
			activeRelationships: graphFilters.relationships,
			searchQuery: graphFilters.searchQuery,
		}),
		[
			graphFilters.connectedOnly,
			graphFilters.round,
			graphFilters.roundMode,
			graphFilters.relationships,
			graphFilters.searchQuery,
		],
	);

	const handleGraphFiltersChange = useCallback(
		(filters: GraphFilterSnapshot) => {
			setGraphFilters({
				connectedOnly: filters.connectedOnly,
				round: filters.selectedRound,
				roundMode: filters.roundMode,
				relationships: filters.activeRelationships,
				searchQuery: filters.searchQuery,
			});
		},
		[setGraphFilters],
	);

	const handleClearFocusNode = useCallback(() => {
		const store = useAppStore.getState();
		if (store.focusedNodeId !== null) setFocusedNodeId(null);
		else if (store.selectedGraphThesisId !== null) setSelectedGraphThesis(null);
	}, [setFocusedNodeId, setSelectedGraphThesis]);

	const taskArchivedState = archivedState?.taskId === taskId ? archivedState : null;

	// Preserve last live state across the brief live -> completed archived fetch window
	const lastLiveRef = useRef<{ taskId: string; state: SSEState } | null>(null);
	if (lastLiveRef.current && lastLiveRef.current.taskId !== taskId) {
		lastLiveRef.current = null;
	}
	if (isRunning && !replayMode && (sseState.findings.length > 0 || sseState.agents.length > 0)) {
		lastLiveRef.current = { taskId, state: sseState };
	} else if (!isRunning && taskArchivedState && lastLiveRef.current?.taskId === taskId) {
		lastLiveRef.current = null;
	}

	const isTransitioningFromLive =
		!replayMode && !isRunning && !taskArchivedState && !archivedError && lastLiveRef.current?.taskId === taskId;
	const isAwaitingCompletedArchive =
		!replayMode &&
		!isRunning &&
		!taskArchivedState &&
		!isTransitioningFromLive &&
		!archivedError &&
		taskStatus === "completed";

	useEffect(() => {
		if (isAwaitingCompletedArchive) {
			preloadKnowledgeGraph();
		}
	}, [isAwaitingCompletedArchive]);

	const src = replayMode
		? replay.state
		: isRunning
			? sseState
			: isTransitioningFromLive
				? lastLiveRef.current?.state
				: taskArchivedState;

	const derived = useMemo<DerivedState>(
		() => ({
			roundState: src?.roundState ?? null,
			agents: src?.agents ?? EMPTY_AGENT_STATUSES,
			findings: src?.findings ?? EMPTY_FINDINGS,
			connections: src?.connections ?? EMPTY_CONNECTIONS,
			theses: src?.theses ?? EMPTY_THESES,
			activity: src?.activity ?? EMPTY_ACTIVITY,
			status: replayMode
				? replay.state.status
				: isRunning
					? sseState.status
					: isTransitioningFromLive
						? "running"
						: (taskArchivedState?.status ?? (taskStatus === "completed" ? "completed" : "failed")),
			agentMeta: src?.agentMeta ?? EMPTY_AGENTS,
		}),
		[
			src,
			replayMode,
			replay.state.status,
			isRunning,
			sseState.status,
			isTransitioningFromLive,
			taskArchivedState?.status,
			taskStatus,
		],
	);

	const derivedRef = useRef(derived);
	derivedRef.current = derived;

	const isArchivedErrorView = !replayMode && !isRunning && Boolean(archivedError) && !taskArchivedState;
	const isArchivedLoadingView =
		!replayMode &&
		!isRunning &&
		!taskArchivedState &&
		!isTransitioningFromLive &&
		!isAwaitingCompletedArchive &&
		!archivedError;
	const isLaunchPhase =
		!replayMode && (derived.status === "queued" || derived.status === "running") && derived.findings.length === 0;
	const canRenderAgentDetail = !isArchivedErrorView && !isArchivedLoadingView && !isLaunchPhase;

	useEffect(() => {
		if (activeAgentId && !canRenderAgentDetail) {
			setActiveAgentId(null);
		}
	}, [activeAgentId, canRenderAgentDetail, setActiveAgentId]);

	const replayMetaRef = useRef({
		replayMode,
		loading: replay.loading,
		error: replay.error,
		totalEvents: replay.totalEvents,
		playing: replay.playing,
		currentIndex: replay.currentIndex,
		speed: replay.speed,
		roundBoundaries: replay.roundBoundaries,
	});
	replayMetaRef.current = {
		replayMode,
		loading: replay.loading,
		error: replay.error,
		totalEvents: replay.totalEvents,
		playing: replay.playing,
		currentIndex: replay.currentIndex,
		speed: replay.speed,
		roundBoundaries: replay.roundBoundaries,
	};

	const totalRounds = useMemo(() => {
		if (replayMode && replay.roundBoundaries.length > 0) {
			return Math.max(...replay.roundBoundaries.map((b) => b.round));
		}
		if (derived.status === "completed") {
			if (loadedSummary?.stats.roundsCompleted && loadedSummary.stats.roundsCompleted > 0) {
				return loadedSummary.stats.roundsCompleted;
			}
			let maxR = 0;
			for (const f of derived.findings) {
				if (f.round > maxR) maxR = f.round;
			}
			for (const c of derived.connections) {
				if (c.round > maxR) maxR = c.round;
			}
			if (maxR > 0) return maxR;
			const fallback = derived.roundState?.round_number ?? 0;
			return fallback > 0 ? fallback : undefined;
		}
		return undefined;
	}, [
		replayMode,
		replay.roundBoundaries,
		derived.status,
		loadedSummary?.stats.roundsCompleted,
		derived.roundState,
		derived.findings,
		derived.connections,
	]);

	useEffect(() => {
		setAgentMetaInStore(derived.agentMeta);
	}, [derived.agentMeta, setAgentMetaInStore]);

	// Apply same-task replay deep-link updates (e.g. popstate while already in replay mode)
	const lastAppliedDeepLinkRef = useRef<{ taskId: string; deepLink: typeof replayDeepLink }>({
		taskId,
		deepLink: replayDeepLink,
	});
	const pendingReplaySeekRef = useRef(false);
	const {
		pause: pauseReplay,
		restart: restartReplay,
		seekTo: seekReplay,
		jumpToRound: jumpReplayRound,
		setSpeed: setReplaySpeed,
	} = replay;
	const latestReplayGraphRef = useRef({
		findings: replay.state.findings,
		connections: replay.state.connections,
		theses: replay.state.theses,
	});
	latestReplayGraphRef.current = {
		findings: replay.state.findings,
		connections: replay.state.connections,
		theses: replay.state.theses,
	};
	useEffect(() => {
		if (!replayMode || lastAppliedDeepLinkRef.current.taskId !== taskId) {
			lastAppliedDeepLinkRef.current = { taskId, deepLink: replayDeepLink };
			pendingReplaySeekRef.current = false;
			return;
		}
		if (replay.loading || replay.totalEvents === 0) return;
		if (replayDeepLink === lastAppliedDeepLinkRef.current.deepLink) {
			if (pendingReplaySeekRef.current) {
				pendingReplaySeekRef.current = false;
				setActiveGraphState(latestReplayGraphRef.current);
			}
			return;
		}
		const prevDeepLink = lastAppliedDeepLinkRef.current.deepLink;
		lastAppliedDeepLinkRef.current = { taskId, deepLink: replayDeepLink };
		setReplaySpeed(replayDeepLink?.speed ?? DEFAULT_REPLAY_SPEED);

		let targetIdx: number | null = null;
		if (!replayDeepLink) {
			if (prevDeepLink !== null) {
				targetIdx = 0;
				restartReplay();
			}
		} else if (replayDeepLink.step !== undefined) {
			targetIdx = Math.max(0, Math.min(Math.floor(replayDeepLink.step), replay.totalEvents - 1));
			pauseReplay();
			seekReplay(replayDeepLink.step);
		} else if (replayDeepLink.round !== undefined) {
			targetIdx = resolveRoundIndex(replay.roundBoundaries, replayDeepLink.round);
			pauseReplay();
			jumpReplayRound(replayDeepLink.round);
		} else if (prevDeepLink?.step !== undefined || prevDeepLink?.round !== undefined) {
			targetIdx = 0;
			restartReplay();
		}

		const willChangeFrame = targetIdx !== null && targetIdx !== replay.currentIndex;
		pendingReplaySeekRef.current = willChangeFrame;
		if (willChangeFrame) {
			setActiveGraphState(null);
		}
	}, [
		taskId,
		replayMode,
		replay.loading,
		replay.totalEvents,
		replay.currentIndex,
		replay.roundBoundaries,
		replayDeepLink,
		pauseReplay,
		restartReplay,
		seekReplay,
		jumpReplayRound,
		setReplaySpeed,
		setActiveGraphState,
	]);

	// Keep store activeGraphState synced for zero-fetch ThesisDetail & Finding overlays
	const activeFindings = replayMode ? replay.state.findings : derived.findings;
	const activeConnections = replayMode ? replay.state.connections : derived.connections;
	const activeTheses = replayMode ? replay.state.theses : derived.theses;
	useEffect(() => {
		if (
			isAwaitingCompletedArchive ||
			(replayMode && (replay.loading || replay.totalEvents === 0 || pendingReplaySeekRef.current))
		) {
			setActiveGraphState(null);
			return;
		}
		setActiveGraphState({
			findings: activeFindings,
			connections: activeConnections,
			theses: activeTheses,
		});
	}, [
		isAwaitingCompletedArchive,
		replayMode,
		replay.loading,
		replay.totalEvents,
		activeFindings,
		activeConnections,
		activeTheses,
		setActiveGraphState,
	]);

	// Keep URL replay cursor updated when paused or scrubbed (avoids rapid replaceState during active playback)
	useEffect(() => {
		if (!replayMode || replay.loading || replay.playing || replay.totalEvents === 0) return;
		setReplayCursor({
			step: replay.currentIndex,
			speed: replay.speed,
		});
	}, [
		replayMode,
		replay.loading,
		replay.playing,
		replay.currentIndex,
		replay.speed,
		replay.totalEvents,
		setReplayCursor,
	]);

	const prevReplaySpeedRef = useRef(replay.speed);
	useEffect(() => {
		if (!replayMode || replay.loading || replay.totalEvents === 0) {
			prevReplaySpeedRef.current = replay.speed;
			return;
		}
		if (prevReplaySpeedRef.current !== replay.speed) {
			prevReplaySpeedRef.current = replay.speed;
			setReplayCursor({
				step: replay.currentIndex,
				speed: replay.speed,
			});
		}
	}, [replayMode, replay.loading, replay.totalEvents, replay.speed, replay.currentIndex, setReplayCursor]);

	const handleReplaySetSpeed = useCallback(
		(nextSpeed: ReplaySpeed) => {
			setReplaySpeed(nextSpeed);
			const r = replayMetaRef.current;
			if (!r.loading && r.totalEvents > 0) {
				setReplayCursor({
					step: r.currentIndex,
					speed: nextSpeed,
				});
			}
		},
		[setReplaySpeed, setReplayCursor],
	);

	const handleReplayRestart = useCallback(() => {
		restartReplay();
		const r = replayMetaRef.current;
		if (!r.loading && r.totalEvents > 0) {
			setReplayCursor({
				step: 0,
				speed: r.speed,
			});
		}
	}, [restartReplay, setReplayCursor]);

	const handleReplayJumpToRound = useCallback(
		(round: number) => {
			jumpReplayRound(round);
			const r = replayMetaRef.current;
			if (!r.loading && r.totalEvents > 0) {
				setReplayCursor({
					step: resolveRoundIndex(r.roundBoundaries, round),
					speed: r.speed,
				});
			}
		},
		[jumpReplayRound, setReplayCursor],
	);

	const controlsReplay = useMemo<ReplayController>(
		() => ({
			...replay,
			setSpeed: handleReplaySetSpeed,
			restart: handleReplayRestart,
			jumpToRound: handleReplayJumpToRound,
		}),
		[replay, handleReplaySetSpeed, handleReplayRestart, handleReplayJumpToRound],
	);

	const hasOpenDrawer = useAppStore((s) => Boolean(s.activeAgentId || s.thesisOverlay || s.findingOverlay));

	const pauseReplayForInspection = useCallback(() => {
		const r = replayMetaRef.current;
		if (r.replayMode && !r.loading && r.error === null && r.totalEvents > 0 && r.playing) {
			pauseReplay();
			setReplayCursor({
				step: r.currentIndex,
				speed: r.speed,
			});
		}
	}, [pauseReplay, setReplayCursor]);

	useEffect(() => {
		if (
			hasOpenDrawer &&
			replayMode &&
			replay.playing &&
			!replay.loading &&
			replay.error === null &&
			replay.totalEvents > 0
		) {
			pauseReplayForInspection();
		}
	}, [
		hasOpenDrawer,
		replayMode,
		replay.playing,
		replay.loading,
		replay.error,
		replay.totalEvents,
		pauseReplayForInspection,
	]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: replay.currentIndex ensures re-evaluation after same-task popstate seek onto non-graph events
	useEffect(() => {
		if (!pendingAgentId) return;
		const isReplayReady =
			replayMode &&
			!replay.loading &&
			replay.error === null &&
			replayRetryState === "idle" &&
			!pendingReplaySeekRef.current;
		const isLiveReady = isRunning && !replayMode && sseState.connected && !isLaunchPhase;
		const isArchivedReady = !replayMode && !isRunning && taskArchivedState !== null;
		if (!isReplayReady && !isLiveReady && !isArchivedReady) return;

		const matched =
			derived.agentMeta.find((m) => m.id.toLowerCase() === pendingAgentId)?.id ??
			derived.agents.find((a) => a.agent_id.toLowerCase() === pendingAgentId)?.agent_id ??
			derived.findings.find((f) => f.agent_id.toLowerCase() === pendingAgentId)?.agent_id;
		if (matched) {
			pauseReplayForInspection();
			setActiveAgentId(matched);
		} else {
			clearPendingDeepLinks({ agent: true });
		}
	}, [
		pendingAgentId,
		replayMode,
		replay.loading,
		replay.error,
		replay.currentIndex,
		replayRetryState,
		isRunning,
		isLaunchPhase,
		sseState.connected,
		taskArchivedState,
		derived.agentMeta,
		derived.agents,
		derived.findings,
		pauseReplayForInspection,
		setActiveAgentId,
		clearPendingDeepLinks,
	]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: replay.currentIndex ensures re-evaluation after same-task popstate seek onto non-graph events
	useEffect(() => {
		if (!focusedNodeId && !selectedGraphThesisId) return;
		const isReplayReady =
			replayMode &&
			!replay.loading &&
			replay.error === null &&
			replayRetryState === "idle" &&
			!pendingReplaySeekRef.current;
		const isLiveReady = isRunning && !replayMode && sseState.connected;
		if (!isReplayReady && !isLiveReady) return;

		if (isReplayReady && replay.totalEvents === 0) {
			clearPendingDeepLinks({ focus: true });
			return;
		}

		clearInvalidFocus({
			findingIds: new Set(derived.findings.map((f) => f.id)),
			thesisIds: new Set(derived.theses.map((t) => t.id)),
		});
	}, [
		focusedNodeId,
		selectedGraphThesisId,
		replayMode,
		replay.loading,
		replay.error,
		replay.totalEvents,
		replay.currentIndex,
		replayRetryState,
		isRunning,
		sseState.connected,
		derived.findings,
		derived.theses,
		clearInvalidFocus,
		clearPendingDeepLinks,
	]);

	const { togglePlay, stepForward, stepBackward } = replay;
	useEffect(() => {
		if (!replayMode || replay.loading || replay.totalEvents === 0) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.defaultPrevented || isComposingEvent(e)) return;
			if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
			if (hasOpenModalOrMenu() || document.querySelector('[role="dialog"]')) return;
			const store = useAppStore.getState();
			if (store.thesisOverlay || store.findingOverlay || store.activeAgentId) return;

			if (e.key === " ") {
				if (isSpaceInteractiveTarget(e.target)) return;
				e.preventDefault();
				togglePlay();
			} else if (e.key === "ArrowRight") {
				if (isRangeInputTarget(e.target)) return;
				e.preventDefault();
				stepForward();
			} else if (e.key === "ArrowLeft") {
				if (isRangeInputTarget(e.target)) return;
				e.preventDefault();
				stepBackward();
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [replayMode, replay.loading, replay.totalEvents, togglePlay, stepForward, stepBackward]);

	const handleOpenThesis = useCallback(
		(thesisId: string, options?: DrawerNavOptions) => {
			pauseReplayForInspection();
			onOpenThesis(thesisId, options);
		},
		[pauseReplayForInspection, onOpenThesis],
	);

	const handleOpenAgent = useCallback(
		(agentId: AgentId) => {
			pauseReplayForInspection();
			setActiveAgentId(agentId);
		},
		[pauseReplayForInspection, setActiveAgentId],
	);

	const handleToggleAgent = useCallback(
		(agentId: AgentId) => {
			const next = new Set(useAppStore.getState().graphFilters.hiddenAgents);
			if (next.has(agentId)) next.delete(agentId);
			else next.add(agentId);
			setGraphFilters({ hiddenAgents: [...next] });
		},
		[setGraphFilters],
	);

	const handleResetHiddenAgents = useCallback(() => {
		setGraphFilters({ hiddenAgents: [] });
	}, [setGraphFilters]);

	const handleAgentOpenFinding = useCallback(
		(finding: Finding) => {
			pauseReplayForInspection();
			const { agentMeta, findings, connections } = derivedRef.current;
			const currentAgentId = useAppStore.getState().activeAgentId;
			const parentLabel = currentAgentId ? getAgentLabel(currentAgentId, agentMeta) : undefined;
			onOpenFinding(finding, findings, connections, {
				pushParent: true,
				parentLabel,
			});
		},
		[onOpenFinding, pauseReplayForInspection],
	);

	const handleAgentOpenThesis = useCallback(
		(thesisId: string) => {
			pauseReplayForInspection();
			const currentAgentId = useAppStore.getState().activeAgentId;
			const parentLabel = currentAgentId ? getAgentLabel(currentAgentId, derivedRef.current.agentMeta) : undefined;
			onOpenThesis(thesisId, {
				pushParent: true,
				parentLabel,
			});
		},
		[onOpenThesis, pauseReplayForInspection],
	);

	const handleOpenFindingById = useCallback(
		(findingId: string) => {
			const { findings, connections } = derivedRef.current;
			const f = findings.find((x) => x.id === findingId);
			if (!f) {
				showToast("Finding is not available in the current view", "info");
				return;
			}
			pauseReplayForInspection();
			onOpenFinding(f, findings, connections);
		},
		[onOpenFinding, pauseReplayForInspection],
	);

	const handleCloseAgent = useCallback(() => {
		setActiveAgentId(null);
	}, [setActiveAgentId]);

	const buildExportTaskState = useCallback((): TaskState | null => {
		if (taskArchivedState) return taskArchivedState;
		const current = derivedRef.current;
		if (current.findings.length === 0 && current.theses.length === 0) return null;
		return {
			taskId,
			title,
			prompt,
			selectedAgents: current.agentMeta.map((m) => m.id),
			status: current.status,
			startedAt,
			completedAt,
			roundState: current.roundState ?? {
				round_number: totalRounds ?? 1,
				round_phase: "complete",
				agents_ready: [],
				started_at: startedAt ?? new Date().toISOString(),
			},
			agents: current.agents,
			findings: current.findings,
			connections: current.connections,
			theses: current.theses,
			activity: current.activity,
			agentMeta: current.agentMeta,
		};
	}, [taskArchivedState, taskId, title, prompt, startedAt, completedAt, totalRounds]);

	const activeTaskIdRef = useRef<string | null>(taskId);
	const exportInFlightRef = useRef(false);
	const exportControllerRef = useRef<AbortController | null>(null);

	useEffect(() => {
		activeTaskIdRef.current = taskId;
		exportControllerRef.current?.abort();
		exportControllerRef.current = null;
		exportInFlightRef.current = false;
		return () => {
			activeTaskIdRef.current = null;
			exportControllerRef.current?.abort();
			exportControllerRef.current = null;
			exportInFlightRef.current = false;
		};
	}, [taskId]);

	const resolveSummaryForExport = useCallback(
		async (state: TaskState, signal: AbortSignal): Promise<StructuredSummary | null> => {
			if (loadedSummary) return loadedSummary;
			if (state.status !== "completed") return null;
			try {
				const res = await loadTaskSummary(state.taskId, signal);
				return "summary" in res && res.summary ? res.summary : null;
			} catch (err) {
				if (isAbortError(err, signal)) throw err;
				return null;
			}
		},
		[loadedSummary],
	);

	const runExport = useCallback(
		(format: "markdown" | "json") => {
			if (exportInFlightRef.current) return;
			const state = buildExportTaskState();
			if (!state) return;
			const targetTaskId = state.taskId;
			const controller = new AbortController();
			exportControllerRef.current = controller;
			exportInFlightRef.current = true;

			void Promise.all([import("../../lib/export-brief"), resolveSummaryForExport(state, controller.signal)])
				.then(([exportMod, summary]) => {
					if (controller.signal.aborted || activeTaskIdRef.current !== targetTaskId) return;
					const isMarkdown = format === "markdown";
					const content = isMarkdown
						? exportMod.buildExecutiveBriefMarkdown(state, summary)
						: exportMod.buildAnalysisExportJson(state, summary);
					const filename = isMarkdown
						? `${exportMod.slugifyFilename(state.title || state.taskId)}-brief.md`
						: `${exportMod.slugifyFilename(state.title || state.taskId)}-analysis.json`;
					const mimeType = isMarkdown ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8";
					const ok = exportMod.downloadTextFile(filename, content, mimeType);
					if (ok) {
						showToast(`Exported ${filename}`, "success");
					} else {
						showToast("Could not download file in this browser", "error");
					}
				})
				.catch((err: unknown) => {
					if (isAbortError(err, controller.signal) || activeTaskIdRef.current !== targetTaskId) return;
					showToast(
						format === "markdown" ? "Failed to export Markdown brief" : "Failed to export analysis JSON",
						"error",
					);
				})
				.finally(() => {
					if (exportControllerRef.current === controller) {
						exportControllerRef.current = null;
						exportInFlightRef.current = false;
					}
				});
		},
		[buildExportTaskState, resolveSummaryForExport],
	);

	const handleExportMarkdown = useCallback(() => runExport("markdown"), [runExport]);
	const handleExportJson = useCallback(() => runExport("json"), [runExport]);

	const getShareUrl = useCallback(() => {
		const store = useAppStore.getState();
		const routeState = store.getCurrentRouteState();
		const r = replayMetaRef.current;
		if (r.replayMode && !r.loading && r.totalEvents > 0) {
			routeState.mode = "replay";
			routeState.step = r.currentIndex;
			delete routeState.round;
			if (r.speed !== DEFAULT_REPLAY_SPEED) routeState.speed = r.speed;
			else delete routeState.speed;
		}
		const path = buildRouteURL(routeState);
		return typeof window !== "undefined" ? `${window.location.origin}${path}` : path;
	}, []);

	const [justCompleted, setJustCompleted] = useState(false);
	const prevStatusRef = useRef<TaskStatus>(derived.status);
	const prevReplayModeRef = useRef(replayMode);

	// biome-ignore lint/correctness/useExhaustiveDependencies: taskId resets local view state
	useEffect(() => {
		setJustCompleted(false);
		prevStatusRef.current = derived.status;
		prevReplayModeRef.current = replayMode;
	}, [taskId]);

	useEffect(() => {
		const wasReplay = prevReplayModeRef.current;
		prevReplayModeRef.current = replayMode;
		if (!replayMode && !wasReplay && prevStatusRef.current === "running" && derived.status === "completed") {
			setJustCompleted(true);
			const timer = setTimeout(() => setJustCompleted(false), 1200);
			prevStatusRef.current = derived.status;
			return () => clearTimeout(timer);
		}
		prevStatusRef.current = derived.status;
	}, [derived.status, replayMode]);

	// Archived error view (never an infinite spinner)
	if (isArchivedErrorView) {
		return (
			<div className="flex h-full flex-col">
				<TaskHeader
					title={title}
					prompt={prompt}
					currentRound={1}
					status="failed"
					startedAt={startedAt}
					completedAt={completedAt}
					taskId={taskId}
					onOpenMobileMenu={onOpenMobileMenu}
					onOpenShortcuts={onOpenShortcuts}
				/>
				<div
					role="alert"
					className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center animate-fade-in"
				>
					<div className="icon-circle-error">
						<span className="text-lg text-error" aria-hidden="true">
							!
						</span>
					</div>
					<div>
						<h2 className="text-[14px] font-medium text-error">Failed to load analysis</h2>
						<p className="mt-1 text-[13px] text-text-tertiary">{archivedError}</p>
					</div>
					<button type="button" onClick={onRetryArchived} className="btn-ghost px-4 py-1.5 text-[12.5px]">
						Retry
					</button>
				</div>
			</div>
		);
	}

	// Non-running initial archived load (keep spinner for non-completed tasks)
	if (isArchivedLoadingView) {
		return (
			<div className="flex h-full flex-col">
				<TaskHeader
					title={title}
					prompt={prompt}
					currentRound={1}
					status={taskStatus}
					startedAt={startedAt}
					completedAt={completedAt}
					taskId={taskId}
					onOpenMobileMenu={onOpenMobileMenu}
					onOpenShortcuts={onOpenShortcuts}
				/>
				<div role="status" className="flex flex-1 flex-col items-center justify-center gap-3">
					<span className="spinner-lg" aria-hidden="true" />
					<span className="text-[12px] text-text-tertiary">Loading knowledge graph...</span>
				</div>
			</div>
		);
	}

	const currentRoundNumber = derived.roundState?.round_number ?? 1;
	const headerPhase = replayMode
		? replay.isComplete
			? "Complete"
			: !replay.playing
				? "Paused"
				: inferAgentPhase(derived.agents)
		: derived.status === "running"
			? inferAgentPhase(derived.agents)
			: null;

	// Launch phase (live queued/running with zero findings yet)
	if (isLaunchPhase) {
		return (
			<div className="flex h-full flex-col">
				<TaskHeader
					title={title}
					prompt={prompt}
					currentRound={currentRoundNumber}
					totalRounds={totalRounds}
					status={derived.status}
					startedAt={startedAt}
					completedAt={completedAt}
					connected={isRunning ? sseState.connected : undefined}
					taskId={taskId}
					findingsCount={0}
					connectionsCount={0}
					thesesCount={0}
					phase={headerPhase}
					replayMode={false}
					onOpenMobileMenu={onOpenMobileMenu}
					onOpenShortcuts={onOpenShortcuts}
				/>
				<Suspense fallback={<ViewLoadingFallback label="Preparing agents..." />}>
					<TaskLaunchView
						prompt={prompt}
						status={derived.status}
						agentMeta={derived.agentMeta}
						agents={derived.agents}
						roundState={derived.roundState}
						totalRounds={totalRounds}
						startedAt={startedAt}
					/>
				</Suspense>
			</div>
		);
	}

	// Determine body content
	let bodyContent: React.ReactNode;

	if (replayMode) {
		if (replay.error && replayRetryState === "idle") {
			bodyContent = (
				<div
					role="alert"
					className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center animate-fade-in"
				>
					<div className="icon-circle-error">
						<span className="text-lg text-error" aria-hidden="true">
							!
						</span>
					</div>
					<div className="max-w-sm">
						<h2 className="text-[14px] font-medium text-error">Unable to load replay</h2>
						<p className="mt-1 text-[13px] text-text-tertiary">{replay.error}</p>
					</div>
					<div className="flex items-center gap-2.5">
						<button type="button" onClick={handleRetryReplay} className="btn-primary px-4 py-1.5 text-[12.5px]">
							Retry
						</button>
						<button type="button" onClick={onExitReplay} className="btn-ghost px-4 py-1.5 text-[12.5px]">
							Return to Summary
						</button>
					</div>
				</div>
			);
		} else if (replay.loading || replayRetryState !== "idle") {
			bodyContent = (
				<div role="status" className="flex flex-1 flex-col items-center justify-center gap-3">
					<span className="spinner-lg" aria-hidden="true" />
					<span className="text-[12px] text-text-tertiary">Preparing recorded event stream...</span>
				</div>
			);
		} else if (replay.totalEvents === 0) {
			bodyContent = (
				<div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center animate-fade-in">
					<div className="flex h-12 w-12 items-center justify-center rounded-full border border-border-light bg-surface text-text-tertiary">
						<PlayIcon size={16} variant="outline" />
					</div>
					<div className="max-w-sm">
						<h2 className="text-[14px] font-medium text-text-primary">No replayable events recorded for this run</h2>
						<p className="mt-1 text-[13px] text-text-tertiary">
							This analysis does not have an event stream available for step-by-step replay.
						</p>
					</div>
					<button type="button" onClick={onExitReplay} className="btn-primary px-4 py-2 text-[12.5px]">
						Return to Summary
					</button>
				</div>
			);
		} else {
			bodyContent = (
				<>
					<Suspense fallback={<ReplayBarFallback />}>
						<ReplayControlsBar key={taskId} replay={controlsReplay} onExitReplay={onExitReplay} />
					</Suspense>
					<Suspense fallback={<ViewLoadingFallback label="Loading live replay..." />}>
						<RunningView
							key={taskId}
							taskId={taskId}
							taskStatus={derived.status}
							findings={derived.findings}
							connections={derived.connections}
							theses={derived.theses}
							activity={derived.activity}
							agents={derived.agents}
							agentMeta={derived.agentMeta}
							hiddenAgents={hiddenAgents}
							initialGraphFilters={initialGraphFilters}
							onGraphFiltersChange={handleGraphFiltersChange}
							focusedNodeId={focusedNodeId}
							onClearFocusNode={handleClearFocusNode}
							replayStartedAt={startedAt}
							pinnedPositions={replay.pinnedPositions}
							onOpenThesis={handleOpenThesis}
							onOpenFindingById={handleOpenFindingById}
							onOpenAgent={handleOpenAgent}
							onToggleAgent={handleToggleAgent}
							onResetHiddenAgents={handleResetHiddenAgents}
						/>
					</Suspense>
				</>
			);
		}
	} else if (derived.status === "cancelled" && derived.findings.length === 0) {
		bodyContent = <CancelledEmptyView />;
	} else if (derived.status === "failed" && derived.findings.length === 0) {
		bodyContent = <FailedEmptyView />;
	} else if (derived.status === "completed") {
		bodyContent = (
			<CompletedView
				key={taskId}
				taskId={taskId}
				justCompleted={justCompleted}
				graphLoading={isAwaitingCompletedArchive}
				archivedState={taskArchivedState}
				loadedSummary={loadedSummary}
				findings={derived.findings}
				connections={derived.connections}
				theses={derived.theses}
				agentMeta={derived.agentMeta}
				hiddenAgents={hiddenAgents}
				initialGraphFilters={initialGraphFilters}
				onGraphFiltersChange={handleGraphFiltersChange}
				focusedNodeId={focusedNodeId}
				onClearFocusNode={handleClearFocusNode}
				mobileTab={mobileTab}
				onChangeMobileTab={setMobileTab}
				onSummaryLoaded={handleSummaryLoaded}
				onOpenThesis={handleOpenThesis}
				onOpenFindingById={handleOpenFindingById}
				onFocusThesisOnGraph={focusThesisOnGraph}
				onOpenAgent={handleOpenAgent}
				onToggleAgent={handleToggleAgent}
				onResetHiddenAgents={handleResetHiddenAgents}
			/>
		);
	} else {
		const partialBanner =
			derived.status === "cancelled"
				? "This analysis was cancelled — displaying partial findings collected before cancellation."
				: derived.status === "failed"
					? "This analysis encountered an error — displaying partial findings collected before failure."
					: undefined;

		bodyContent = (
			<Suspense fallback={<ViewLoadingFallback label="Loading live view..." />}>
				<RunningView
					key={taskId}
					taskId={taskId}
					taskStatus={derived.status}
					findings={derived.findings}
					connections={derived.connections}
					theses={derived.theses}
					activity={derived.activity}
					agents={derived.agents}
					agentMeta={derived.agentMeta}
					hiddenAgents={hiddenAgents}
					initialGraphFilters={initialGraphFilters}
					onGraphFiltersChange={handleGraphFiltersChange}
					focusedNodeId={focusedNodeId}
					onClearFocusNode={handleClearFocusNode}
					partialBanner={partialBanner}
					onOpenThesis={handleOpenThesis}
					onOpenFindingById={handleOpenFindingById}
					onOpenAgent={handleOpenAgent}
					onToggleAgent={handleToggleAgent}
					onResetHiddenAgents={handleResetHiddenAgents}
				/>
			</Suspense>
		);
	}

	const canExport =
		!replayMode &&
		!isAwaitingCompletedArchive &&
		(derived.status === "completed" ||
			((derived.status === "failed" || derived.status === "cancelled") && derived.findings.length > 0));
	const backEntry = drawerBackStack[drawerBackStack.length - 1] ?? null;
	const canGoBack = drawerBackStack.length > 0;
	const backLabel = backEntry?.label;

	return (
		<div className="flex h-full flex-col">
			<TaskHeader
				title={title}
				prompt={prompt}
				currentRound={currentRoundNumber}
				totalRounds={totalRounds}
				status={derived.status}
				startedAt={startedAt}
				completedAt={completedAt}
				connected={isRunning && !replayMode ? sseState.connected : undefined}
				taskId={taskId}
				findingsCount={derived.findings.length}
				connectionsCount={derived.connections.length}
				thesesCount={derived.theses.length}
				phase={headerPhase}
				replayMode={replayMode}
				replayPlaying={replay.playing}
				replayComplete={replay.isComplete}
				canExport={canExport}
				onToggleReplay={IS_DEMO_MODE ? onToggleReplay : undefined}
				onExportMarkdown={canExport ? handleExportMarkdown : undefined}
				onExportJson={canExport ? handleExportJson : undefined}
				getShareUrl={getShareUrl}
				onOpenMobileMenu={onOpenMobileMenu}
				onOpenShortcuts={onOpenShortcuts}
			/>
			{bodyContent}
			{activeAgentId && (
				<ErrorBoundary
					resetKey={`${taskId}:${activeAgentId}`}
					fallback={(err, reset) => (
						<DrawerErrorFallback
							title="Unable to display agent details"
							error={err}
							onRetry={reset}
							onClose={() => {
								reset();
								handleCloseAgent();
							}}
						/>
					)}
				>
					<Suspense fallback={null}>
						<AgentDetail
							taskId={taskId}
							agentId={activeAgentId}
							agent={derived.agents.find((a) => a.agent_id === activeAgentId) ?? null}
							findings={derived.findings}
							connections={derived.connections}
							theses={derived.theses}
							agentMeta={derived.agentMeta}
							taskStatus={derived.status}
							totalRounds={totalRounds}
							canGoBack={canGoBack}
							backLabel={backLabel}
							onGoBack={goBackDrawer}
							onClose={handleCloseAgent}
							onOpenFinding={handleAgentOpenFinding}
							onOpenThesis={handleAgentOpenThesis}
						/>
					</Suspense>
				</ErrorBoundary>
			)}
		</div>
	);
}
