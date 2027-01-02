import { lazy, memo, Suspense, useEffect, useRef, useState } from "react";
import { isAbortError } from "../../lib/api";
import { loadTaskSummary, triggerTaskSummary } from "../../lib/data-source";
import type { AgentId, AgentMeta, InvestmentThesis, StructuredSummary, TaskState } from "../../lib/types";

const loadSummaryContent = () => import("./SummaryContent");
const SummaryContent = lazy(() => loadSummaryContent().then((m) => ({ default: m.SummaryContent })));

interface Props {
	taskId: string;
	status: "queued" | "running" | "completed" | "failed" | "cancelled";
	taskState?: TaskState | null;
	agentMeta?: AgentMeta[];
	theses?: InvestmentThesis[];
	onOpenThesis?: (thesisId: string) => void;
	onOpenFinding?: (findingId: string) => void;
	onOpenAgent?: (agentId: AgentId) => void;
	onFocusThesisOnGraph?: (thesisId: string) => void;
	onSummaryLoaded?: (summary: StructuredSummary | null) => void;
}

export const TaskSummary = memo(function TaskSummary({
	taskId,
	status,
	taskState = null,
	agentMeta = [],
	theses = [],
	onOpenThesis,
	onOpenFinding,
	onOpenAgent,
	onFocusThesisOnGraph,
	onSummaryLoaded,
}: Props) {
	const [summary, setSummary] = useState<StructuredSummary | null>(null);
	const [loading, setLoading] = useState(status === "completed");
	const [error, setError] = useState<string | null>(null);
	const [checked, setChecked] = useState(false);
	const [pollTrigger, setPollTrigger] = useState(0);
	const prevTaskIdRef = useRef<string | null>(null);
	const retryControllerRef = useRef<AbortController | null>(null);
	const onSummaryLoadedRef = useRef(onSummaryLoaded);
	onSummaryLoadedRef.current = onSummaryLoaded;

	// biome-ignore lint/correctness/useExhaustiveDependencies: pollTrigger intentionally retriggers polling after manual retry
	useEffect(() => {
		if (status !== "completed") return;
		void loadSummaryContent().catch(() => {});
		const isNewTask = prevTaskIdRef.current !== taskId;
		prevTaskIdRef.current = taskId;
		if (isNewTask) {
			setSummary(null);
			setChecked(false);
			onSummaryLoadedRef.current?.(null);
		}
		setError(null);
		setLoading(true);

		let pollTimer: ReturnType<typeof setInterval> | null = null;
		let cancelled = false;
		let checking = false;
		const controller = new AbortController();

		const stopPolling = () => {
			if (pollTimer) {
				clearInterval(pollTimer);
				pollTimer = null;
			}
		};

		const startPolling = () => {
			if (!cancelled && !pollTimer) {
				pollTimer = setInterval(() => {
					void checkSummary();
				}, 3000);
			}
		};

		const applySummary = (loaded: StructuredSummary) => {
			setSummary(loaded);
			setLoading(false);
			setChecked(true);
			stopPolling();
			onSummaryLoadedRef.current?.(loaded);
		};

		const checkSummary = async () => {
			if (checking || cancelled) return;
			checking = true;
			try {
				const data = await loadTaskSummary(taskId, controller.signal);
				if (cancelled) return;

				if ("summary" in data && data.summary) {
					applySummary(data.summary);
				} else if ("status" in data && data.status === "generating") {
					setChecked(true);
					startPolling();
				} else {
					setChecked(true);
					stopPolling();
					try {
						const result = await triggerTaskSummary(taskId, controller.signal);
						if (cancelled) return;
						if ("summary" in result && result.summary) {
							applySummary(result.summary);
						} else if ("status" in result && result.status === "generating") {
							startPolling();
						} else {
							setError("Failed to generate summary");
							setLoading(false);
						}
					} catch (e) {
						if (isAbortError(e, controller.signal)) return;
						if (!cancelled) {
							setError("Failed to generate summary");
							setLoading(false);
						}
					}
				}
			} catch (e) {
				if (isAbortError(e, controller.signal)) return;
				if (!cancelled) {
					setChecked(true);
					setError("Failed to fetch summary");
					setLoading(false);
					stopPolling();
				}
			} finally {
				checking = false;
			}
		};

		void checkSummary();

		return () => {
			cancelled = true;
			controller.abort();
			retryControllerRef.current?.abort();
			stopPolling();
		};
	}, [taskId, status, pollTrigger]);

	if (status !== "completed") return null;

	const showSkeleton = !summary && (loading || (!checked && !error));
	const skeletonNode = (
		<div role="status" className="flex flex-col gap-5 py-4 animate-fade-in">
			<div className="flex items-center gap-2.5">
				<span aria-hidden="true" className="spinner" />
				<span className="text-[13px] font-medium text-text-secondary">
					{checked && !summary ? "Generating analysis summary" : "Loading analysis summary"}
				</span>
			</div>

			<div className="mt-1 flex flex-col gap-4">
				<div className="h-4 w-3/4 rounded animate-shimmer" />
				<div className="flex flex-col gap-2 rounded-md border border-border/60 p-3">
					<div className="h-3 w-1/3 rounded animate-shimmer" />
					<div className="h-3 w-full rounded animate-shimmer" style={{ animationDelay: "0.1s" }} />
					<div className="h-3 w-5/6 rounded animate-shimmer" style={{ animationDelay: "0.2s" }} />
				</div>
				{["a", "b", "c"].map((id, i) => (
					<div key={id} className="flex flex-col gap-2">
						<div className="h-3 w-1/4 rounded animate-shimmer" style={{ animationDelay: `${0.1 * i}s` }} />
						<div className="h-3 w-full rounded animate-shimmer" style={{ animationDelay: `${0.1 * i + 0.05}s` }} />
						<div className="h-3 w-4/5 rounded animate-shimmer" style={{ animationDelay: `${0.1 * i + 0.1}s` }} />
					</div>
				))}
			</div>
		</div>
	);

	return (
		<div className="flex flex-col">
			{showSkeleton && skeletonNode}

			{error && !loading && (
				<div role="alert" className="flex items-center justify-between py-2 text-body text-error">
					{error}
					<button
						type="button"
						onClick={() => {
							retryControllerRef.current?.abort();
							const ctrl = new AbortController();
							retryControllerRef.current = ctrl;
							setLoading(true);
							setError(null);
							triggerTaskSummary(taskId, ctrl.signal)
								.then((r) => {
									if (ctrl.signal.aborted) return;
									if ("summary" in r && r.summary) {
										setSummary(r.summary);
										setLoading(false);
										onSummaryLoadedRef.current?.(r.summary);
									} else if ("status" in r && r.status === "generating") {
										setError(null);
										setLoading(true);
										setPollTrigger((n) => n + 1);
									} else {
										setError("Failed to generate summary");
										setLoading(false);
									}
								})
								.catch((e) => {
									if (isAbortError(e, ctrl.signal)) return;
									if (!ctrl.signal.aborted) {
										setError("Failed to generate summary");
										setLoading(false);
									}
								});
						}}
						className="btn-ghost"
					>
						Retry
					</button>
				</div>
			)}

			{summary && (
				<Suspense fallback={skeletonNode}>
					<div className="animate-fade-in">
						<SummaryContent
							taskId={taskId}
							summary={summary}
							taskState={taskState}
							agentMeta={agentMeta}
							theses={theses}
							onOpenThesis={onOpenThesis}
							onOpenFinding={onOpenFinding}
							onOpenAgent={onOpenAgent}
							onFocusThesisOnGraph={onFocusThesisOnGraph}
						/>
					</div>
				</Suspense>
			)}
		</div>
	);
});
