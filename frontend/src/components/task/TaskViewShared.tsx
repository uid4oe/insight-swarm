import { lazy, useEffect, useState } from "react";
import { useRovingTabIndex } from "../../hooks/useRovingTabIndex";
import { IS_DEMO_MODE } from "../../lib/config";
import { loadDemoEvents, loadDemoSnapshot, loadDemoSummary } from "../../lib/demo-source";

const DESKTOP_SPLIT_QUERY = "(min-width: 64rem)";

export const LazyKnowledgeGraph = lazy(() =>
	import("../graph/KnowledgeGraph").then((m) => ({ default: m.KnowledgeGraph })),
);

export function preloadKnowledgeGraph(): void {
	void import("../graph/KnowledgeGraph").catch(() => {});
}

export function prefetchDemoAnalysis(taskId: string): void {
	if (!IS_DEMO_MODE) return;
	void loadDemoSnapshot(taskId).catch(() => {});
	void loadDemoSummary(taskId).catch(() => {});
	preloadKnowledgeGraph();
}

export function prefetchReplayAssets(taskId: string): void {
	void import("./ReplayControlsBar").catch(() => {});
	void import("./RunningView").catch(() => {});
	void import("../graph/graphBuilder").catch(() => {});
	preloadKnowledgeGraph();
	if (IS_DEMO_MODE) {
		void loadDemoEvents(taskId).catch(() => {});
		void loadDemoSnapshot(taskId).catch(() => {});
	}
}

export function useIsDesktopSplit(): boolean {
	const [isDesktop, setIsDesktop] = useState(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
		return window.matchMedia(DESKTOP_SPLIT_QUERY).matches;
	});

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const mql = window.matchMedia(DESKTOP_SPLIT_QUERY);
		setIsDesktop(mql.matches);
		const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
		mql.addEventListener("change", onChange);
		return () => mql.removeEventListener("change", onChange);
	}, []);

	return isDesktop;
}

export function getMobileTabPanelProps(idPrefix: string, tabId: string, isDesktop: boolean) {
	if (isDesktop) return {};
	return {
		id: `${idPrefix}-panel-${tabId}`,
		role: "tabpanel" as const,
		"aria-labelledby": `${idPrefix}-tab-${tabId}`,
	};
}

export function GraphFallback() {
	return (
		<div
			role="status"
			className="graph-observatory-stage flex h-full min-h-[280px] flex-col items-center justify-center gap-3 rounded-xl border border-border text-center"
		>
			<span className="spinner-lg" aria-hidden="true" />
			<span className="text-[12px] text-text-tertiary">Loading knowledge graph...</span>
		</div>
	);
}

export function GraphErrorFallback({ error, onRetry }: { error: Error; onRetry: () => void }) {
	return (
		<div
			role="alert"
			className="flex h-full min-h-[280px] flex-col items-center justify-center gap-3 rounded-md border border-border/60 bg-graph-bg px-6 text-center"
		>
			<div className="icon-circle-error">
				<span className="text-lg text-error" aria-hidden="true">
					!
				</span>
			</div>
			<div className="max-w-sm">
				<h2 className="text-[14px] font-medium text-error">Unable to render knowledge graph</h2>
				<p className="mt-1 text-[12.5px] text-text-tertiary">
					{error.message || "An unexpected error occurred while loading the graph."}
				</p>
			</div>
			<button type="button" onClick={onRetry} className="btn-ghost px-4 py-1.5 text-[12px]">
				Retry
			</button>
		</div>
	);
}

export interface MobileTabOption<T extends string> {
	id: T;
	label: string;
	count?: number;
}

export function MobileTabBar<T extends string>({
	idPrefix,
	label = "View mode",
	options,
	activeTab,
	onSelect,
}: {
	idPrefix: string;
	label?: string;
	options: ReadonlyArray<MobileTabOption<T>>;
	activeTab: T;
	onSelect: (tab: T) => void;
}) {
	const activeIndex = Math.max(
		0,
		options.findIndex((option) => option.id === activeTab),
	);
	const { getItemProps } = useRovingTabIndex({
		count: options.length,
		activeIndex,
		orientation: "horizontal",
		onSelect: (index) => {
			const next = options[index];
			if (next) onSelect(next.id);
		},
	});

	return (
		<div className="shrink-0 border-b border-border/60 bg-panel/70 px-3.5 py-2 sm:px-4 lg:hidden">
			<div role="tablist" aria-label={label} className="flex items-center gap-1 rounded-lg bg-surface/40 p-1">
				{options.map((option, index) => {
					const isActive = option.id === activeTab;
					return (
						<button
							key={option.id}
							id={`${idPrefix}-tab-${option.id}`}
							type="button"
							role="tab"
							aria-selected={isActive}
							aria-controls={`${idPrefix}-panel-${option.id}`}
							{...getItemProps(index)}
							onClick={() => onSelect(option.id)}
							className={`min-h-[36px] pointer-coarse:min-h-11 flex-1 cursor-pointer rounded-md px-2 py-1.5 text-[12px] font-medium tabular-nums transition-colors ${
								isActive
									? "bg-surface text-text-primary shadow-elevated"
									: "text-text-tertiary hover:text-text-secondary"
							}`}
						>
							{option.label}
							{option.count !== undefined && <span className="ml-1 font-mono text-[11px]">({option.count})</span>}
						</button>
					);
				})}
			</div>
		</div>
	);
}
