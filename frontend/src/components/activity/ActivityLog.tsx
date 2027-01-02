import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRovingTabIndex } from "../../hooks/useRovingTabIndex";
import { buildAgentMap } from "../../lib/agents";
import { prefersReducedMotion } from "../../lib/dom";
import type { ActivityEntry, AgentMeta, TaskStatus } from "../../lib/types";
import { ActivityRow } from "./ActivityRow";
import { computeRoundStats, NOISE_ACTIONS, sortActivityEntriesNewestFirst } from "./activity-utils";

type ActivityFilter = "all" | "findings" | "links" | "theses";

const ACTIVITY_FILTERS: ReadonlyArray<{ id: ActivityFilter; label: string }> = [
	{ id: "all", label: "All" },
	{ id: "findings", label: "Findings" },
	{ id: "links", label: "Links" },
	{ id: "theses", label: "Theses" },
];

const FILTER_EMPTY_LABELS: Record<Exclude<ActivityFilter, "all">, string> = {
	findings: "finding",
	links: "link",
	theses: "thesis",
};

const FILTER_PLURAL_LABELS: Record<Exclude<ActivityFilter, "all">, string> = {
	findings: "findings",
	links: "links",
	theses: "theses",
};

function formatFilterAnnouncement(filter: ActivityFilter, count: number): string {
	if (filter === "all") {
		if (count === 0) return "No activity events match filter";
		return `Showing ${count} activity ${count === 1 ? "event" : "events"}`;
	}
	if (count === 0) {
		return `No ${FILTER_EMPTY_LABELS[filter]} events match filter`;
	}
	const label = count === 1 ? FILTER_EMPTY_LABELS[filter] : FILTER_PLURAL_LABELS[filter];
	return `Showing ${count} ${label} ${count === 1 ? "event" : "events"}`;
}

function matchesActivityFilter(action: string, filter: ActivityFilter): boolean {
	if (filter === "all") return true;
	if (filter === "findings") return action === "write_finding" || action === "react_to_finding";
	if (filter === "links") return action === "create_connection";
	return action === "create_thesis" || action === "vote_on_thesis" || action === "thesis_challenge";
}

function getEntryKey(entry: ActivityEntry | undefined): string | null {
	if (!entry) return null;
	return entry.id !== 0 ? String(entry.id) : `${entry.agent_id}:${entry.created_at}:${entry.action}:${entry.summary}`;
}

interface Props {
	activity: ActivityEntry[];
	agentMeta?: AgentMeta[];
	className?: string;
	replayStartedAt?: string | null;
	taskStatus?: TaskStatus;
	findingsCount?: number;
	connectionsCount?: number;
	thesesCount?: number;
}

export const ActivityLog = memo(function ActivityLog({
	activity,
	agentMeta = [],
	className = "",
	replayStartedAt,
	taskStatus,
	findingsCount,
	connectionsCount,
	thesesCount,
}: Props) {
	const agentMap = useMemo(() => buildAgentMap(agentMeta), [agentMeta]);
	const [filter, setFilter] = useState<ActivityFilter>("all");
	const [filterAnnouncement, setFilterAnnouncement] = useState("");
	const [hasNewAbove, setHasNewAbove] = useState(false);
	const feedRef = useRef<HTMLDivElement>(null);
	const prevLatestKeyRef = useRef<string | null>(null);
	const prevFilterRef = useRef<ActivityFilter>(filter);
	const userChangedFilterRef = useRef(false);

	const handleSelectFilter = useCallback((nextFilter: ActivityFilter) => {
		setFilter((current) => {
			if (current === nextFilter) return current;
			userChangedFilterRef.current = true;
			return nextFilter;
		});
	}, []);

	const filterActiveIndex = Math.max(
		0,
		ACTIVITY_FILTERS.findIndex((opt) => opt.id === filter),
	);
	const filterRoving = useRovingTabIndex({
		count: ACTIVITY_FILTERS.length,
		activeIndex: filterActiveIndex,
		orientation: "horizontal",
		onSelect: (index) => {
			const next = ACTIVITY_FILTERS[index];
			if (next) handleSelectFilter(next.id);
		},
	});

	const [nowMs, setNowMs] = useState(() => Date.now());
	useEffect(() => {
		if (replayStartedAt) return;
		setNowMs(Date.now());
		const t = setInterval(() => setNowMs(Date.now()), 5000);
		return () => clearInterval(t);
	}, [replayStartedAt]);

	const visibleEvents = useMemo(() => {
		return activity.filter((a) => !NOISE_ACTIONS.has(a.action));
	}, [activity]);

	const feed = useMemo(() => {
		const matched =
			filter === "all" ? visibleEvents : visibleEvents.filter((a) => matchesActivityFilter(a.action, filter));
		return matched.slice(0, 80);
	}, [visibleEvents, filter]);

	useEffect(() => {
		if (!userChangedFilterRef.current) return;
		userChangedFilterRef.current = false;
		setFilterAnnouncement(formatFilterAnnouncement(filter, feed.length));
	}, [filter, feed.length]);

	const roundGroups = useMemo(() => {
		const byRound = new Map<number, ActivityEntry[]>();
		for (const entry of feed) {
			const arr = byRound.get(entry.round);
			if (arr) arr.push(entry);
			else byRound.set(entry.round, [entry]);
		}

		const rounds = [...byRound.keys()].sort((a, b) => b - a);

		return rounds.map((round) => {
			const entries = sortActivityEntriesNewestFirst(byRound.get(round) ?? []);
			return { round, entries, stats: computeRoundStats(entries) };
		});
	}, [feed]);

	const latestEntryKey = useMemo(() => getEntryKey(roundGroups[0]?.entries[0]), [roundGroups]);

	useEffect(() => {
		if (prevFilterRef.current !== filter) {
			prevFilterRef.current = filter;
			prevLatestKeyRef.current = latestEntryKey;
			setHasNewAbove(false);
			if (feedRef.current) feedRef.current.scrollTop = 0;
			return;
		}
		const prevKey = prevLatestKeyRef.current;
		prevLatestKeyRef.current = latestEntryKey;
		const scrolledDown = (feedRef.current?.scrollTop ?? 0) > 80;
		if (prevKey !== null && latestEntryKey !== null && latestEntryKey !== prevKey && scrolledDown) {
			setHasNewAbove(true);
		} else if (!scrolledDown) {
			setHasNewAbove(false);
		}
	}, [latestEntryKey, filter]);

	const handleScroll = useCallback(() => {
		const el = feedRef.current;
		if (!el) return;
		if (el.scrollTop <= 80) {
			setHasNewAbove(false);
		}
	}, []);

	const scrollToLatest = useCallback(() => {
		const el = feedRef.current;
		if (el) {
			el.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
		}
		setHasNewAbove(false);
	}, []);

	const needsComputedTotals =
		findingsCount === undefined || connectionsCount === undefined || thesesCount === undefined;
	const totals = useMemo(() => {
		if (!needsComputedTotals) return { findings: 0, connections: 0, theses: 0 };
		let findings = 0;
		let connections = 0;
		let theses = 0;
		for (const a of activity) {
			if (a.action === "write_finding") findings++;
			else if (a.action === "create_connection") connections++;
			else if (a.action === "create_thesis") theses++;
		}
		return { findings, connections, theses };
	}, [activity, needsComputedTotals]);

	const displayFindings = findingsCount ?? totals.findings;
	const displayConnections = connectionsCount ?? totals.connections;
	const displayTheses = thesesCount ?? totals.theses;
	const isTerminal = taskStatus === "completed" || taskStatus === "failed" || taskStatus === "cancelled";

	return (
		<div className={`flex flex-col ${className}`}>
			<div className="border-b border-border px-3.5 py-2">
				<div className="flex items-center justify-between">
					<span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">Activity</span>
					<div className="flex items-center gap-2.5 font-mono text-[10px] tabular-nums text-text-quaternary">
						{displayFindings > 0 && (
							<span
								role="img"
								className="flex items-center gap-1"
								title={`${displayFindings} ${displayFindings === 1 ? "finding" : "findings"}`}
								aria-label={`${displayFindings} ${displayFindings === 1 ? "finding" : "findings"}`}
							>
								<span aria-hidden="true" className="text-action-finding">
									◆
								</span>{" "}
								{displayFindings}
							</span>
						)}
						{displayConnections > 0 && (
							<span
								role="img"
								className="flex items-center gap-1"
								title={`${displayConnections} ${displayConnections === 1 ? "connection" : "connections"}`}
								aria-label={`${displayConnections} ${displayConnections === 1 ? "connection" : "connections"}`}
							>
								<span aria-hidden="true" className="text-action-connection">
									━
								</span>{" "}
								{displayConnections}
							</span>
						)}
						{displayTheses > 0 && (
							<span
								role="img"
								className="flex items-center gap-1"
								title={`${displayTheses} ${displayTheses === 1 ? "thesis" : "theses"}`}
								aria-label={`${displayTheses} ${displayTheses === 1 ? "thesis" : "theses"}`}
							>
								<span aria-hidden="true" className="text-action-thesis">
									★
								</span>{" "}
								{displayTheses}
							</span>
						)}
					</div>
				</div>

				<fieldset
					aria-label="Filter activity by category"
					className="m-0 mt-2 flex min-w-0 flex-wrap items-center gap-1 border-0 p-0"
				>
					{ACTIVITY_FILTERS.map((opt, idx) => {
						const active = filter === opt.id;
						return (
							<button
								key={opt.id}
								type="button"
								aria-pressed={active}
								{...filterRoving.getItemProps(idx)}
								onClick={() => handleSelectFilter(opt.id)}
								className={`min-h-[28px] pointer-coarse:min-h-10 cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium transition-colors ${
									active
										? "border-accent/40 bg-accent/12 text-text-primary"
										: "border-transparent bg-transparent text-text-quaternary hover:bg-chip hover:text-text-secondary"
								}`}
							>
								{opt.label}
							</button>
						);
					})}
				</fieldset>
				<div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
					{filterAnnouncement}
				</div>
			</div>

			{visibleEvents.length === 0 ? (
				<div className="flex flex-1 items-center justify-center px-3 py-8">
					<span className="text-[11px] text-text-quaternary">
						{isTerminal ? "No activity recorded" : "Waiting for activity..."}
					</span>
				</div>
			) : feed.length === 0 ? (
				<div className="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-8 text-center">
					<span className="text-[11px] text-text-quaternary">
						No {filter === "all" ? "" : `${FILTER_EMPTY_LABELS[filter]} `}activity yet
					</span>
					<button
						type="button"
						onClick={() => handleSelectFilter("all")}
						className="min-h-[28px] pointer-coarse:min-h-10 cursor-pointer rounded-md border border-border/70 bg-surface/60 px-2.5 py-1 text-[11px] font-medium text-text-secondary transition-colors hover:border-border-light hover:bg-surface hover:text-text-primary"
					>
						Show all
					</button>
				</div>
			) : (
				<div className="relative flex min-h-0 flex-1 flex-col">
					{hasNewAbove && (
						<button
							type="button"
							onClick={scrollToLatest}
							className="hud-frosted absolute left-1/2 top-2 z-20 inline-flex min-h-[28px] pointer-coarse:min-h-10 -translate-x-1/2 cursor-pointer items-center gap-1 rounded-full border border-accent/35 px-2.5 py-1 font-mono text-[10px] font-medium text-accent motion-safe:transition-[background-color,border-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-accent/60 hover:bg-surface"
						>
							<span aria-hidden="true">↑</span>
							<span>Latest</span>
						</button>
					)}
					<div
						ref={feedRef}
						onScroll={handleScroll}
						className="scrollbar-thin overscroll-contain flex-1 overflow-y-auto"
					>
						{roundGroups.map((group) => (
							<div key={group.round}>
								<div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-bg px-3 py-1">
									<span className="font-mono text-[10px] font-semibold tabular-nums text-text-quaternary">
										R{group.round}
									</span>
									<span className="h-px flex-1 bg-border" />
									<div className="flex items-center gap-1.5 font-mono text-[10px] tabular-nums text-text-quaternary">
										{group.stats.findings > 0 && <span>{group.stats.findings}f</span>}
										{group.stats.connections > 0 && <span>{group.stats.connections}c</span>}
										{group.stats.reactions > 0 && <span>{group.stats.reactions}r</span>}
										{group.stats.theses > 0 && <span>{group.stats.theses}t</span>}
									</div>
								</div>

								{group.entries.map((entry, i) => (
									<ActivityRow
										key={entry.id !== 0 ? entry.id : `${entry.agent_id}-${entry.created_at}-${entry.action}-${i}`}
										entry={entry}
										agentMap={agentMap}
										isLatest={group === roundGroups[0] && i === 0}
										replayStartedAt={replayStartedAt}
										nowMs={replayStartedAt ? undefined : nowMs}
									/>
								))}
							</div>
						))}
					</div>
				</div>
			)}
		</div>
	);
});
