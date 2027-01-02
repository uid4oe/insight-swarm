import { memo, useMemo } from "react";
import { useTheme } from "../../hooks/useTheme";
import { type AgentMap, buildAgentMap, getAgentColor, getAgentShortLabel } from "../../lib/agents";
import {
	buildFindingIndexMap,
	CHALLENGE_RULE_MIN_RATIO,
	CONTRADICTION_MAX_RATIO,
	CONTRADICTION_MIN_RATIO,
	type EmergenceAnalytics,
	resolveFindingUuidMentions,
	type VoteMatrixCell,
} from "../../lib/emergence-analytics";
import { pct } from "../../lib/format";
import type { AgentMeta, Finding, StructuredSummary, TaskState } from "../../lib/types";
import { AgentDots } from "./AgentDots";
import { CollapsibleSection } from "./CollapsibleSection";

const EMPTY_FINDINGS: Finding[] = [];

interface Props {
	analytics: EmergenceAnalytics;
	taskState: TaskState | null;
	summary: StructuredSummary;
	agentMeta?: AgentMeta[];
	agentMap?: AgentMap;
	findingIndexMap?: Map<string, number>;
	selectedGraphThesisId?: string | null;
	onFocusThesisOnGraph?: (thesisId: string) => void;
	onOpenThesis?: (thesisId: string) => void;
	onOpenFinding?: (findingId: string) => void;
}

const HIGHLIGHT_TYPE_LABEL: Record<string, { label: string; style: string }> = {
	reaction_dialogue: { label: "Dialogue", style: "pill-info" },
	stance_shift: { label: "Stance Shift", style: "pill-warning" },
	hidden_consensus: { label: "Consensus", style: "pill-success" },
	blind_spot: { label: "Blind Spot", style: "pill-error" },
};

const AGENT_MATRIX_ABBR: Record<string, string> = {
	financial: "Fin",
	operational: "Ops",
	legal: "Leg",
	market: "Mkt",
	management: "Mgmt",
};

function getAgentMatrixAbbr(agentId: string, agentMap: AgentMap): string {
	const mapped = AGENT_MATRIX_ABBR[agentId.toLowerCase()];
	if (mapped) return mapped;
	const short = getAgentShortLabel(agentId, agentMap);
	return short.length <= 4 ? short : short.slice(0, 4).trimEnd();
}

function sanitizeQuotedFragment(text: string): string {
	return text.replace(/\s+[a-z]'(?=[.,;:\s]|$)/g, "…'");
}

function renderVoteCell(cell: VoteMatrixCell) {
	switch (cell) {
		case "support":
			return (
				<span
					role="img"
					className="font-mono text-[11px] font-bold text-success"
					title="Supported thesis"
					aria-label="Supported thesis"
				>
					▲
				</span>
			);
		case "challenge":
			return (
				<span
					role="img"
					className="font-mono text-[11px] font-bold text-error"
					title="Challenged thesis"
					aria-label="Challenged thesis"
				>
					▼
				</span>
			);
		case "author":
			return (
				<span
					role="img"
					className="font-mono text-[11px] font-bold text-thesis"
					title="Authored thesis"
					aria-label="Authored thesis"
				>
					★
				</span>
			);
		case "evidence":
			return (
				<span
					role="img"
					className="font-mono text-[10px] text-accent"
					title="Contributed evidence"
					aria-label="Contributed evidence"
				>
					●
				</span>
			);
		default:
			return (
				<span
					role="img"
					className="font-mono text-[11px] text-text-quaternary"
					title="No direct vote or evidence"
					aria-label="No direct vote or evidence"
				>
					·
				</span>
			);
	}
}

export const EmergencePanel = memo(function EmergencePanel({
	analytics,
	taskState,
	summary,
	agentMeta = [],
	agentMap: agentMapProp,
	findingIndexMap: findingIndexMapProp,
	selectedGraphThesisId,
	onFocusThesisOnGraph,
	onOpenThesis,
	onOpenFinding,
}: Props) {
	const { theme } = useTheme();
	const agentMap = useMemo(() => agentMapProp ?? buildAgentMap(agentMeta), [agentMapProp, agentMeta]);
	const findings = taskState?.findings ?? EMPTY_FINDINGS;
	const findingIndexMap = useMemo(
		() => findingIndexMapProp ?? buildFindingIndexMap(findings),
		[findingIndexMapProp, findings],
	);

	const crossPct = pct(analytics.crossAgentConnectionRate);
	const challengePct = pct(analytics.challengeVoteRatio);
	const contradictionPct = pct(analytics.contradictionRatio);
	const rulePct = pct(CHALLENGE_RULE_MIN_RATIO);
	const minBandPct = pct(CONTRADICTION_MIN_RATIO);
	const maxBandPct = pct(CONTRADICTION_MAX_RATIO);

	const challengeMeta = useMemo(() => {
		switch (analytics.challengeStatus) {
			case "strong_dissent":
				return { label: "Strong dissent", shortLabel: "Strong", text: "text-success", bar: "bg-success/80" };
			case "meets_rule":
				return { label: "Meets 30% rule", shortLabel: "≥30% ok", text: "text-success", bar: "bg-success/75" };
			case "below_rule":
				return { label: "Below 30% rule", shortLabel: "<30% rule", text: "text-warning", bar: "bg-warning/75" };
			default:
				return {
					label: "No votes",
					shortLabel: "No votes",
					text: "text-text-quaternary",
					bar: "bg-text-quaternary/50",
				};
		}
	}, [analytics.challengeStatus]);

	const contradictionMeta = useMemo(() => {
		if (analytics.totalConnections === 0) {
			return { label: "No links", shortLabel: "No links", text: "text-text-quaternary", dot: "bg-text-quaternary" };
		}
		switch (analytics.contradictionBand) {
			case "balanced":
				return {
					label: `${minBandPct}–${maxBandPct}% band`,
					shortLabel: `${minBandPct}–${maxBandPct}%`,
					text: "text-success",
					dot: "bg-success",
				};
			case "deficit":
				return {
					label: `Below ${minBandPct}%`,
					shortLabel: `<${minBandPct}%`,
					text: "text-warning",
					dot: "bg-warning",
				};
			default:
				return {
					label: `Above ${maxBandPct}%`,
					shortLabel: `>${maxBandPct}%`,
					text: "text-warning",
					dot: "bg-warning",
				};
		}
	}, [analytics.totalConnections, analytics.contradictionBand, minBandPct, maxBandPct]);

	const maxRoundFindings = useMemo(
		() => Math.max(1, ...analytics.roundMaturity.map((r) => r.findings)),
		[analytics.roundMaturity],
	);
	const maxRoundCrossAgent = useMemo(
		() => Math.max(1, ...analytics.roundMaturity.map((r) => r.crossAgentConnections)),
		[analytics.roundMaturity],
	);

	const topContested = analytics.mostContestedTheses.slice(0, 3);
	const topContradictions = analytics.strongestContradictions.slice(0, 3);
	const highlights = summary.collaborationHighlights ?? [];
	const specialistCount = analytics.agentMatrix.length || summary.stats.agentsActive;
	const roundCount = analytics.roundMaturity.length || summary.stats.roundsCompleted;

	return (
		<div className="surface-card @container space-y-2.5 rounded-xl p-3">
			<div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
				<span className="min-w-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">
					Emergence &amp; Tension Telemetry
				</span>
				<span className="shrink-0 whitespace-nowrap font-mono text-[10px] tabular-nums text-text-quaternary">
					{specialistCount} {specialistCount === 1 ? "specialist" : "specialists"} · {roundCount}{" "}
					{roundCount === 1 ? "round" : "rounds"}
				</span>
			</div>

			{/* Responsive KPI Strip */}
			<div className="grid grid-cols-1 gap-2 @[280px]:grid-cols-3">
				{/* KPI 1: Cross-Agent Links */}
				<div className="flex min-w-0 flex-col justify-between rounded-lg border border-border bg-surface/75 px-2.5 py-2 shadow-[var(--panel-rim)] motion-safe:transition-[border-color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border-light hover:bg-surface/90">
					<div>
						<div className="truncate text-[9.5px] font-medium uppercase tracking-wide text-text-tertiary @[410px]:text-[10px]">
							Cross-Agent
						</div>
						<div className="mt-0.5 font-mono text-[18px] font-semibold leading-tight tabular-nums text-text-primary">
							{crossPct}%
						</div>
						<div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-hover">
							<div className="h-full rounded-full bg-accent/80 transition-[width]" style={{ width: `${crossPct}%` }} />
						</div>
					</div>
					<div className="mt-1.5 flex items-center justify-between gap-1.5 font-mono text-[9.5px] leading-snug tabular-nums text-text-quaternary @[410px]:text-[10px]">
						<span className="min-w-0 truncate">
							{analytics.crossAgentCount}/{analytics.totalConnections} links
						</span>
					</div>
				</div>

				{/* KPI 2: Challenge Rate vs 30% Rule */}
				<div className="flex min-w-0 flex-col justify-between rounded-lg border border-border bg-surface/75 px-2.5 py-2 shadow-[var(--panel-rim)] motion-safe:transition-[border-color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border-light hover:bg-surface/90">
					<div>
						<div className="truncate text-[9.5px] font-medium uppercase tracking-wide text-text-tertiary @[410px]:text-[10px]">
							<span className="@[410px]:hidden">Challenge</span>
							<span className="hidden @[410px]:inline">Challenge Rate</span>
						</div>
						<div
							className={`mt-0.5 font-mono text-[18px] font-semibold leading-tight tabular-nums ${challengeMeta.text}`}
						>
							{challengePct}%
						</div>
						<div
							className="relative mt-1.5 h-1.5 w-full rounded-full bg-surface-hover"
							title={`Minimum ${rulePct}% challenge vote rule`}
						>
							<div
								className={`h-full rounded-full transition-[width] ${challengeMeta.bar}`}
								style={{ width: `${challengePct}%` }}
							/>
							<span
								className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-[2px] -translate-x-1/2 rounded-full bg-text-primary/80"
								style={{ left: `${rulePct}%` }}
							/>
						</div>
					</div>
					<div className="mt-1.5 flex items-center justify-between gap-1.5 text-[9.5px] leading-snug @[410px]:text-[10px]">
						<span
							className={`min-w-0 truncate font-medium ${challengeMeta.text}`}
							title={
								analytics.totalVotes > 0
									? `${challengeMeta.label} (${analytics.challengeVotes}/${analytics.totalVotes} votes)`
									: challengeMeta.label
							}
						>
							<span className="@[410px]:hidden">{challengeMeta.shortLabel}</span>
							<span className="hidden @[410px]:inline">{challengeMeta.label}</span>
						</span>
						{analytics.totalVotes > 0 && (
							<span className="shrink-0 font-mono tabular-nums text-text-quaternary">
								{analytics.challengeVotes}/{analytics.totalVotes}
							</span>
						)}
					</div>
				</div>

				{/* KPI 3: Contradiction Balance */}
				<div className="flex min-w-0 flex-col justify-between rounded-lg border border-border bg-surface/75 px-2.5 py-2 shadow-[var(--panel-rim)] motion-safe:transition-[border-color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border-light hover:bg-surface/90">
					<div>
						<div className="truncate text-[9.5px] font-medium uppercase tracking-wide text-text-tertiary @[410px]:text-[10px]">
							<span className="@[410px]:hidden">Tensions</span>
							<span className="hidden @[410px]:inline">Contradictions</span>
						</div>
						<div
							className={`mt-0.5 font-mono text-[18px] font-semibold leading-tight tabular-nums ${contradictionMeta.text}`}
						>
							{contradictionPct}%
						</div>
						<div
							className="relative mt-1.5 h-1.5 w-full rounded-full bg-surface-hover"
							title={`Target contradiction band: ${minBandPct}%–${maxBandPct}%`}
						>
							<div
								className="absolute top-0 bottom-0 rounded-sm border-x border-success/70 bg-success/25"
								style={{ left: `${minBandPct}%`, width: `${maxBandPct - minBandPct}%` }}
							/>
							<span
								className={`absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-panel ${contradictionMeta.dot}`}
								style={{ left: `clamp(4px, ${contradictionPct}%, calc(100% - 4px))` }}
							/>
						</div>
					</div>
					<div className="mt-1.5 flex items-center justify-between gap-1.5 text-[9.5px] leading-snug @[410px]:text-[10px]">
						<span
							className={`min-w-0 truncate font-medium ${contradictionMeta.text}`}
							title={`${contradictionMeta.label} (${analytics.contradictionCount} contradictions)`}
						>
							<span className="@[410px]:hidden">{contradictionMeta.shortLabel}</span>
							<span className="hidden @[410px]:inline">{contradictionMeta.label}</span>
						</span>
						<span className="shrink-0 font-mono tabular-nums text-text-quaternary">{analytics.contradictionCount}</span>
					</div>
				</div>
			</div>

			{/* Quick-Jump: Most Contested Theses */}
			{topContested.length > 0 && (
				<div className="space-y-1.5">
					<div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-text-quaternary">
						Most Contested Theses
					</div>
					<div className="space-y-1.5">
						{topContested.map((entry) => {
							const isSelected = selectedGraphThesisId === entry.thesisId;
							return (
								<div
									key={entry.thesisId}
									className={`card-interactive rounded-lg border px-2.5 py-2 ${
										isSelected
											? "border-accent-strong/40 bg-accent-strong/10 shadow-[var(--panel-rim)] hover:border-accent-strong/50"
											: "border-border bg-surface/65 hover:bg-surface"
									}`}
								>
									<button
										type="button"
										aria-pressed={isSelected}
										onClick={() => onFocusThesisOnGraph?.(entry.thesisId)}
										className="flex min-h-[28px] w-full cursor-pointer items-start gap-2 border-none bg-transparent py-1 text-left pointer-coarse:min-h-10"
										title="Focus thesis on knowledge graph"
									>
										<span className="mt-0.5 shrink-0 rounded bg-thesis/20 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-thesis">
											{entry.label}
										</span>
										<span className="line-clamp-2 min-w-0 flex-1 text-[12px] font-medium leading-snug text-text-primary">
											{entry.title}
										</span>
									</button>
									<div className="mt-1.5 flex items-center justify-between gap-2 pl-0.5">
										<div className="flex min-w-0 items-center gap-2 font-mono text-[10px] tabular-nums text-text-quaternary">
											<span>
												<span className="sr-only">
													{entry.challengeCount} challenging, {entry.supportCount} supporting
												</span>
												<span aria-hidden="true">
													<span className="text-error">▼{entry.challengeCount}</span>
													<span className="mx-1 text-text-quaternary">·</span>
													<span className="text-success">▲{entry.supportCount}</span>
												</span>
											</span>
											{entry.emergenceScore >= 2 && (
												<span className="rounded bg-chip px-1.5 py-0.5 text-[10px] text-text-tertiary">
													{entry.emergenceScore} agents
												</span>
											)}
										</div>
										{onOpenThesis && (
											<button
												type="button"
												onClick={() => onOpenThesis(entry.thesisId)}
												className="inline-flex min-h-[28px] shrink-0 cursor-pointer items-center rounded-md border border-border/70 bg-panel/80 px-2.5 py-1 text-[11px] font-medium text-text-tertiary transition-colors hover:border-accent/40 hover:text-text-primary pointer-coarse:min-h-10"
												title="Open full thesis details"
											>
												Detail
											</button>
										)}
									</div>
								</div>
							);
						})}
					</div>
				</div>
			)}

			{/* Quick-Jump: Strongest Contradictions */}
			{topContradictions.length > 0 && (
				<div className="space-y-1.5">
					<div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-text-quaternary">
						Strongest Contradictions
					</div>
					<div className="space-y-1.5">
						{topContradictions.map((c) => {
							const colorA = getAgentColor(c.findingA.agent, agentMap, theme);
							const colorB = getAgentColor(c.findingB.agent, agentMap, theme);
							return (
								<div
									key={c.id}
									className={`space-y-1 rounded-lg border border-border bg-surface/65 px-2.5 py-2 ${
										onOpenFinding ? "card-interactive hover:bg-surface" : ""
									}`}
								>
									<div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
										<div className="flex flex-wrap items-center gap-1.5">
											<span className="font-semibold" style={{ color: colorA }}>
												{getAgentShortLabel(c.findingA.agent, agentMap)}
											</span>
											<span className="text-text-quaternary">vs</span>
											<span className="font-semibold" style={{ color: colorB }}>
												{getAgentShortLabel(c.findingB.agent, agentMap)}
											</span>
											{c.round > 0 && (
												<span className="font-mono text-[10px] tabular-nums text-text-quaternary">R{c.round}</span>
											)}
										</div>
										<span className="rounded bg-error/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-error">
											{pct(c.strength)}%
										</span>
									</div>
									<div className="flex flex-col gap-1 text-[11.5px]">
										{onOpenFinding ? (
											<>
												<button
													type="button"
													onClick={() => onOpenFinding(c.findingA.id)}
													className="flex min-h-[28px] w-full min-w-0 cursor-pointer items-center gap-1 border-none bg-transparent py-1 text-left text-text-secondary hover:text-text-primary hover:underline pointer-coarse:min-h-10"
													title={c.findingA.title}
												>
													<span className="shrink-0 font-mono text-[10px] text-text-quaternary">
														{c.findingA.index !== null ? `#${c.findingA.index}` : "A"}
													</span>
													<span className="min-w-0 flex-1 truncate">{c.findingA.title}</span>
												</button>
												<button
													type="button"
													onClick={() => onOpenFinding(c.findingB.id)}
													className="flex min-h-[28px] w-full min-w-0 cursor-pointer items-center gap-1 border-none bg-transparent py-1 text-left text-text-secondary hover:text-text-primary hover:underline pointer-coarse:min-h-10"
													title={c.findingB.title}
												>
													<span className="shrink-0 font-mono text-[10px] text-text-quaternary">
														{c.findingB.index !== null ? `#${c.findingB.index}` : "B"}
													</span>
													<span className="min-w-0 flex-1 truncate">{c.findingB.title}</span>
												</button>
											</>
										) : (
											<>
												<div className="truncate text-text-secondary">{c.findingA.title}</div>
												<div className="truncate text-text-secondary">{c.findingB.title}</div>
											</>
										)}
									</div>
									{c.reasoning && (
										<p className="line-clamp-2 text-[11.5px] leading-snug text-text-tertiary">{c.reasoning}</p>
									)}
								</div>
							);
						})}
					</div>
				</div>
			)}

			{/* Collapsible: Round-by-Round Graph Maturity */}
			{analytics.roundMaturity.length > 0 && (
				<div className="border-t border-border pt-2">
					<CollapsibleSection
						title="Round-by-Round Maturity"
						count={analytics.roundMaturity.length}
						defaultOpen={false}
						compact
					>
						<div className="space-y-2">
							<div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-text-quaternary">
								<span className="inline-flex items-center gap-1">
									<span className="h-1.5 w-2.5 rounded-xs bg-action-finding/75" /> Findings
								</span>
								<span className="inline-flex items-center gap-1">
									<span className="h-1.5 w-2.5 rounded-xs bg-action-connection/75" /> Cross-agent links
								</span>
								<span className="text-error">
									<span aria-hidden="true">⚡</span> Contradictions
								</span>
								<span className="text-thesis">
									<span aria-hidden="true">★</span> Theses
								</span>
							</div>
							<div className="space-y-1.5">
								{analytics.roundMaturity.map((pt) => {
									const findingPct = pct(pt.findings / maxRoundFindings);
									const connPct = pct(pt.crossAgentConnections / maxRoundCrossAgent);
									return (
										<div
											key={pt.round}
											className="grid grid-cols-[26px_minmax(0,1fr)_66px_32px] items-center gap-2 rounded-md bg-surface/35 px-2 py-1.5"
										>
											<span className="font-mono text-[11px] font-semibold tabular-nums text-text-secondary">
												R{pt.round}
											</span>
											<div className="min-w-0 space-y-1">
												<div className="flex items-center gap-1.5">
													<div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-hover">
														<div
															className="h-full rounded-full bg-action-finding/75"
															style={{ width: `${Math.max(pt.findings > 0 ? 6 : 0, findingPct)}%` }}
														/>
													</div>
													<span className="w-7 shrink-0 text-right font-mono text-[10px] tabular-nums text-text-tertiary">
														{pt.findings}f
													</span>
												</div>
												<div className="flex items-center gap-1.5">
													<div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-hover">
														<div
															className="h-full rounded-full bg-action-connection/75"
															style={{ width: `${Math.max(pt.crossAgentConnections > 0 ? 6 : 0, connPct)}%` }}
														/>
													</div>
													<span className="w-7 shrink-0 text-right font-mono text-[10px] tabular-nums text-text-tertiary">
														{pt.crossAgentConnections}c
													</span>
												</div>
											</div>
											<div className="flex w-[66px] items-center justify-end gap-1 font-mono text-[10px] tabular-nums">
												{pt.contradictions > 0 && (
													<span className="rounded bg-error/10 px-1 py-0.5 text-error" title="Contradictions in round">
														⚡{pt.contradictions}
													</span>
												)}
												{pt.theses > 0 && (
													<span
														className="rounded bg-thesis/15 px-1 py-0.5 text-thesis"
														title="Theses emerged in round"
													>
														★{pt.theses}
													</span>
												)}
											</div>
											<span
												className="w-8 text-right font-mono text-[10px] tabular-nums text-text-quaternary"
												title="Cumulative findings"
											>
												Σ{pt.cumulativeFindings}
											</span>
										</div>
									);
								})}
							</div>
						</div>
					</CollapsibleSection>
				</div>
			)}

			{/* Collapsible: Thesis × Agent Vote Matrix */}
			{analytics.thesisVoteMatrix.length > 0 && analytics.agentMatrix.length > 0 && (
				<div className="border-t border-border pt-2">
					<CollapsibleSection
						title="Thesis × Agent Vote Matrix"
						count={analytics.thesisVoteMatrix.length}
						defaultOpen={false}
						compact
					>
						<div className="space-y-2">
							<div className="scrollbar-thin overflow-x-auto rounded-md border border-border bg-surface/40">
								<table className="w-full border-collapse text-left text-[11px]">
									<thead>
										<tr className="border-b border-border bg-panel/95 text-[10px] text-text-quaternary">
											<th
												scope="col"
												className="sticky left-0 z-10 min-w-[84px] max-w-[92px] bg-panel/95 px-1.5 py-1.5 font-semibold @[330px]:max-w-[106px] @[360px]:min-w-[100px] @[360px]:max-w-[118px] @[360px]:px-2 @[390px]:max-w-[148px] @[420px]:max-w-[160px]"
											>
												Thesis
											</th>
											{analytics.agentMatrix.map((ag) => {
												const fullName = getAgentShortLabel(ag.agentId, agentMap);
												const abbr = getAgentMatrixAbbr(ag.agentId, agentMap);
												return (
													<th
														key={ag.agentId}
														scope="col"
														className="px-1 py-1.5 text-center font-medium @[360px]:px-1.5"
														title={fullName}
														aria-label={fullName}
													>
														<span className="inline-flex items-center gap-0.5 whitespace-nowrap">
															<span
																aria-hidden="true"
																className="h-1.5 w-1.5 shrink-0 rounded-full"
																style={{ backgroundColor: getAgentColor(ag.agentId, agentMap, theme) }}
															/>
															<span>{abbr}</span>
														</span>
													</th>
												);
											})}
											<th scope="col" className="px-1 py-1.5 text-right font-semibold @[360px]:px-1.5">
												Tally
											</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-border/35">
										{analytics.thesisVoteMatrix.map((row) => (
											<tr key={row.thesisId} className="group transition-colors hover:bg-surface/60">
												<td className="sticky left-0 z-10 min-w-[84px] max-w-[92px] bg-panel/95 px-1.5 py-1.5 group-hover:bg-surface @[330px]:max-w-[106px] @[360px]:min-w-[100px] @[360px]:max-w-[118px] @[360px]:px-2 @[390px]:max-w-[148px] @[420px]:max-w-[160px]">
													<button
														type="button"
														onClick={() =>
															onOpenThesis ? onOpenThesis(row.thesisId) : onFocusThesisOnGraph?.(row.thesisId)
														}
														className="flex min-h-[28px] w-full min-w-0 cursor-pointer items-center gap-1 border-none bg-transparent py-1 text-left hover:underline @[360px]:gap-1.5 pointer-coarse:min-h-10"
														title={row.title}
													>
														<span className="shrink-0 font-mono text-[10.5px] font-semibold tabular-nums text-thesis">
															{row.label}
														</span>
														<span className="truncate text-text-secondary">{row.title}</span>
													</button>
												</td>
												{analytics.agentMatrix.map((ag) => (
													<td key={ag.agentId} className="px-1 py-1.5 text-center @[360px]:px-1.5">
														{renderVoteCell(row.cells[ag.agentId] ?? null)}
													</td>
												))}
												<td className="whitespace-nowrap px-1 py-1.5 text-right font-mono text-[10px] tabular-nums @[360px]:px-1.5">
													<span className="sr-only">
														{row.supportCount} supporting, {row.challengeCount} challenging
													</span>
													<span aria-hidden="true" className="text-success">
														▲{row.supportCount}
													</span>{" "}
													<span aria-hidden="true" className="text-error">
														▼{row.challengeCount}
													</span>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
							<div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[10px] text-text-quaternary">
								<span>
									<span aria-hidden="true" className="text-success">
										▲
									</span>{" "}
									Support
								</span>
								<span>
									<span aria-hidden="true" className="text-error">
										▼
									</span>{" "}
									Challenge
								</span>
								<span>
									<span aria-hidden="true" className="text-thesis">
										★
									</span>{" "}
									Author
								</span>
								<span>
									<span aria-hidden="true" className="text-accent">
										●
									</span>{" "}
									Evidence
								</span>
								<span>
									<span aria-hidden="true">·</span> None
								</span>
							</div>
						</div>
					</CollapsibleSection>
				</div>
			)}

			{/* Collapsible: Collaboration Highlights */}
			{highlights.length > 0 && (
				<div className="border-t border-border pt-2">
					<CollapsibleSection title="Collaboration Highlights" count={highlights.length} defaultOpen={false} compact>
						<div className="space-y-1.5">
							{highlights.map((h) => {
								const typeMeta = HIGHLIGHT_TYPE_LABEL[h.type] ?? {
									label: h.type.replace(/_/g, " "),
									style: "pill-info",
								};
								const cleanSummary = sanitizeQuotedFragment(
									resolveFindingUuidMentions(h.summary, findings, findingIndexMap),
								);
								return (
									<div
										key={`${h.type}-${h.round}-${h.agents.join(",")}-${h.summary}`}
										className="rounded-md border border-border/45 bg-surface/35 px-2.5 py-2 space-y-1"
									>
										<div className="flex items-center justify-between gap-2">
											<div className="flex items-center gap-1.5">
												<span className={`pill text-[9.5px] font-semibold ${typeMeta.style}`}>{typeMeta.label}</span>
												<span className="font-mono text-[10px] tabular-nums text-text-quaternary">R{h.round}</span>
											</div>
											<AgentDots agents={h.agents} agentMap={agentMap} />
										</div>
										<p className="text-[12px] leading-snug text-text-tertiary">{cleanSummary}</p>
									</div>
								);
							})}
						</div>
					</CollapsibleSection>
				</div>
			)}
		</div>
	);
});
