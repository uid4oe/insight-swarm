import { memo, Suspense, useEffect, useId, useRef, useState } from "react";
import { pct } from "../../lib/format";
import { useAppStore } from "../../lib/store";
import type {
	ActivityEntry,
	AgentId,
	AgentMeta,
	AgentStatus,
	Connection,
	Finding,
	InvestmentThesis,
	TaskStatus,
} from "../../lib/types";
import { ActivityLog } from "../activity/ActivityLog";
import { AgentStatusBar } from "../agent/AgentStatusBar";
import { ErrorBoundary } from "../common/ErrorBoundary";
import type { PositionMap } from "../graph/graphBuilder";
import type { GraphFilterSnapshot } from "../graph/KnowledgeGraph";
import {
	GraphErrorFallback,
	GraphFallback,
	getMobileTabPanelProps,
	LazyKnowledgeGraph,
	MobileTabBar,
	useIsDesktopSplit,
} from "./TaskViewShared";

export interface RunningViewProps {
	taskId: string;
	taskStatus: TaskStatus;
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	activity: ActivityEntry[];
	agents: AgentStatus[];
	agentMeta: AgentMeta[];
	hiddenAgents: Set<string>;
	initialGraphFilters: Partial<GraphFilterSnapshot>;
	onGraphFiltersChange: (filters: GraphFilterSnapshot) => void;
	focusedNodeId: string | null;
	onClearFocusNode: () => void;
	replayStartedAt?: string | null;
	pinnedPositions?: PositionMap;
	partialBanner?: string;
	onOpenThesis: (thesisId: string) => void;
	onOpenFindingById: (findingId: string) => void;
	onOpenAgent: (agentId: AgentId) => void;
	onToggleAgent: (agentId: AgentId) => void;
	onResetHiddenAgents: () => void;
}

export const RunningView = memo(function RunningView({
	taskId,
	taskStatus,
	findings,
	connections,
	theses,
	activity,
	agents,
	agentMeta,
	hiddenAgents,
	initialGraphFilters,
	onGraphFiltersChange,
	focusedNodeId,
	onClearFocusNode,
	replayStartedAt,
	pinnedPositions,
	partialBanner,
	onOpenThesis,
	onOpenFindingById,
	onOpenAgent,
	onToggleAgent,
	onResetHiddenAgents,
}: RunningViewProps) {
	const [mobilePane, setMobilePane] = useState<"graph" | "activity">("graph");
	const tabIdPrefix = useId();
	const isDesktop = useIsDesktopSplit();
	const graphFocusNonce = useAppStore((s) => s.graphFocusNonce);
	const lastFocusNonceRef = useRef(graphFocusNonce);

	useEffect(() => {
		if (graphFocusNonce !== lastFocusNonceRef.current) {
			lastFocusNonceRef.current = graphFocusNonce;
			setMobilePane("graph");
		}
	}, [graphFocusNonce]);

	return (
		<div className="flex min-h-0 flex-1 flex-col animate-fade-in">
			{partialBanner && (
				<div role="status" className="banner-warning py-1.5 text-[12px]">
					<span className="status-dot" aria-hidden="true" />
					{partialBanner}
				</div>
			)}

			{!isDesktop && (
				<MobileTabBar
					idPrefix={tabIdPrefix}
					activeTab={mobilePane}
					onSelect={setMobilePane}
					options={[
						{ id: "graph", label: "Live Graph", count: findings.length },
						{ id: "activity", label: "Activity & Theses", count: activity.length },
					]}
				/>
			)}

			<div className="flex min-h-0 min-w-0 flex-1">
				<div
					{...getMobileTabPanelProps(tabIdPrefix, "graph", isDesktop)}
					className={`${mobilePane === "graph" ? "flex" : "hidden"} lg:flex min-h-0 min-w-0 flex-1 flex-col`}
				>
					<AgentStatusBar
						agents={agents}
						findings={findings}
						agentMeta={agentMeta}
						hiddenAgents={hiddenAgents}
						onOpenAgent={onOpenAgent}
						onToggleAgent={onToggleAgent}
					/>
					<div className="relative min-h-0 flex-1 px-3 py-3 sm:px-5 sm:py-4">
						{findings.length === 0 ? (
							<div
								role="status"
								className="flex h-full flex-col items-center justify-center gap-3 rounded-md bg-graph-bg text-center"
							>
								<span className="spinner-lg" aria-hidden="true" />
								<p className="text-[13px] text-text-tertiary">Agents analyzing Round 1 — findings incoming...</p>
							</div>
						) : (
							<ErrorBoundary
								resetKey={`${taskId}-${pinnedPositions ? "replay" : "live"}`}
								fallback={(err, reset) => <GraphErrorFallback error={err} onRetry={reset} />}
							>
								<Suspense fallback={<GraphFallback />}>
									<LazyKnowledgeGraph
										key={`${taskId}-${pinnedPositions ? "replay" : "live"}`}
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
										onResetHiddenAgents={onResetHiddenAgents}
										pinnedPositions={pinnedPositions}
										viewKey={mobilePane}
									/>
								</Suspense>
							</ErrorBoundary>
						)}
					</div>
				</div>

				<div
					{...getMobileTabPanelProps(tabIdPrefix, "activity", isDesktop)}
					className={`${mobilePane === "activity" ? "flex" : "hidden"} lg:flex w-full shrink-0 flex-col border-border/60 lg:w-72 lg:border-l`}
				>
					{theses.length > 0 && (
						<div className="flex max-h-[42%] shrink-0 flex-col gap-1.5 overflow-y-auto scrollbar-thin overscroll-contain border-b border-border/60 px-3 py-3">
							<div className="mb-0.5 flex items-center justify-between">
								<span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">Theses</span>
								<span className="font-mono text-[10px] tabular-nums text-text-quaternary">{theses.length}</span>
							</div>
							{theses.map((thesis, idx) => {
								const conf = pct(thesis.confidence);
								const votes = thesis.votes?.length ?? 0;
								return (
									<button
										key={thesis.id}
										type="button"
										className="group w-full cursor-pointer rounded-md border border-border/30 border-l-2 border-l-thesis bg-white/[0.015] px-3 py-2 text-left transition-colors hover:border-border-light/70 hover:border-l-thesis hover:bg-white/[0.03]"
										onClick={() => onOpenThesis(thesis.id)}
									>
										<div className="flex items-start gap-1.5">
											<span className="mt-0.5 shrink-0 rounded bg-thesis/20 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-thesis">
												T{idx + 1}
											</span>
											<div className="line-clamp-2 min-w-0 flex-1 text-[12px] font-medium leading-tight text-text-secondary transition-colors group-hover:text-text-primary">
												{thesis.title}
											</div>
										</div>
										<div className="mt-1.5 flex items-center gap-2">
											<span className="font-mono text-[10px] tabular-nums text-text-quaternary">{conf}%</span>
											{votes > 0 && (
												<span className="font-mono text-[10px] tabular-nums text-text-quaternary">
													{votes} vote{votes !== 1 ? "s" : ""}
												</span>
											)}
										</div>
									</button>
								);
							})}
						</div>
					)}
					<ActivityLog
						activity={activity}
						agentMeta={agentMeta}
						taskStatus={taskStatus}
						replayStartedAt={replayStartedAt}
						findingsCount={findings.length}
						connectionsCount={connections.length}
						thesesCount={theses.length}
						className="min-h-0 flex-1"
					/>
				</div>
			</div>
		</div>
	);
});
