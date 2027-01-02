import { memo, useCallback, useMemo, useState } from "react";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { useTheme } from "../../hooks/useTheme";
import { buildAgentMap, getAgentColor, getAgentLabel } from "../../lib/agents";
import {
	buildFindingIndexMap,
	buildThesisIndexMap,
	computeEmergenceAnalytics,
	resolveFindingUuidMentions,
} from "../../lib/emergence-analytics";
import { formatSourceDisplayTitle, isSafeHttpUrl, pct } from "../../lib/format";
import { useAppStore } from "../../lib/store";
import type { AgentId, AgentMeta, Finding, InvestmentThesis, StructuredSummary, TaskState } from "../../lib/types";
import { CheckIcon, CopyIcon } from "../common/Icons";
import { AgentDots } from "./AgentDots";
import { CollapsibleSection } from "./CollapsibleSection";
import { ConfidenceBar } from "./ConfidenceBar";
import { DebateHealth } from "./DebateHealth";
import { EmergencePanel } from "./EmergencePanel";
import { NarrativeTimeline } from "./NarrativeTimeline";

const PRIORITY_COLORS = {
	high: "pill-error",
	medium: "pill-warning",
	low: "text-text-tertiary bg-surface",
} as const;

const CONSENSUS_COLORS = {
	strong: "pill-success",
	mixed: "pill-warning",
	contested: "pill-error",
} as const;

const EMPTY_FINDINGS: Finding[] = [];
const EMPTY_THESES: InvestmentThesis[] = [];

interface Props {
	taskId?: string;
	summary: StructuredSummary;
	taskState?: TaskState | null;
	agentMeta?: AgentMeta[];
	theses?: InvestmentThesis[];
	onOpenThesis?: (thesisId: string) => void;
	onOpenFinding?: (findingId: string) => void;
	onOpenAgent?: (agentId: AgentId) => void;
	onFocusThesisOnGraph?: (thesisId: string) => void;
}

function summaryToText(s: StructuredSummary, resolve: (text: string) => string): string {
	const lines: string[] = [];
	lines.push(resolve(s.headline), "", resolve(s.overview), "");
	lines.push(
		`Stats: ${s.stats.findings} findings, ${s.stats.connections} connections, ${s.stats.theses} theses, ${s.stats.agentsActive} agents`,
		"",
	);
	if (s.theses.length > 0) {
		lines.push("## Theses");
		for (const t of s.theses)
			lines.push(`- ${resolve(t.title)} (${pct(t.confidence)}%, ${t.consensus}): ${resolve(t.oneLiner)}`);
		lines.push("");
	}
	if (s.recommendations.length > 0) {
		lines.push("## Next Steps");
		for (const r of s.recommendations)
			lines.push(`- [${r.priority}] ${resolve(r.action)}${r.reasoning ? ` — ${resolve(r.reasoning)}` : ""}`);
		lines.push("");
	}
	if (s.riskMatrix.length > 0) {
		lines.push("## Risks");
		for (const r of s.riskMatrix) lines.push(`- [${r.severity}] ${resolve(r.title)}: ${resolve(r.description)}`);
		lines.push("");
	}
	if (s.keyDebates?.length) {
		lines.push("## Key Debates");
		for (const d of s.keyDebates)
			lines.push(`- ${resolve(d.topic)} (${d.resolution.replace("_", " ")}): ${resolve(d.summary)}`);
		lines.push("");
	}
	return lines.join("\n");
}

export const SummaryContent = memo(function SummaryContent({
	taskId,
	summary,
	taskState = null,
	agentMeta,
	theses: realTheses,
	onOpenThesis,
	onOpenFinding,
	onOpenAgent,
	onFocusThesisOnGraph,
}: Props) {
	const { theme } = useTheme();
	const agentMap = useMemo(() => buildAgentMap(agentMeta), [agentMeta]);
	const setHighlight = useAppStore((s) => s.setHighlightedThesis);
	const setSelectedGraphThesis = useAppStore((s) => s.setSelectedGraphThesis);
	const selectedGraphThesisId = useAppStore((s) => s.selectedGraphThesisId);
	const selectedTaskId = useAppStore((s) => s.selectedTaskId);
	const resolvedTaskId = taskId ?? taskState?.taskId ?? selectedTaskId ?? undefined;
	const { copied, triggerCopy } = useCopyFeedback(resolvedTaskId);
	const [showAllSources, setShowAllSources] = useState(false);

	const findings = taskState?.findings ?? EMPTY_FINDINGS;
	const findingIndexMap = useMemo(() => buildFindingIndexMap(findings), [findings]);
	const resolveText = useCallback(
		(text: string) => resolveFindingUuidMentions(text, findings, findingIndexMap),
		[findings, findingIndexMap],
	);

	const analytics = useMemo(() => computeEmergenceAnalytics(taskState, summary), [taskState, summary]);

	const handleCopy = useCallback(() => {
		void triggerCopy(summaryToText(summary, resolveText), "Summary copied to clipboard", "Could not copy summary");
	}, [summary, resolveText, triggerCopy]);

	const thesisIdByTitle = useMemo(() => {
		const map = new Map<string, string>();
		for (const t of summary.theses) {
			if (t.id) map.set(t.title, t.id);
		}
		if (realTheses) {
			for (const t of realTheses) {
				if (!map.has(t.title)) map.set(t.title, t.id);
			}
		}
		return map;
	}, [summary.theses, realTheses]);

	const thesisIndexMap = useMemo(() => buildThesisIndexMap(realTheses ?? EMPTY_THESES), [realTheses]);

	const getThesisId = (title: string): string | undefined => thesisIdByTitle.get(title);

	const handleThesisClick = useCallback(
		(thesisId: string | undefined) => {
			if (!thesisId) return;
			if (selectedGraphThesisId === thesisId) {
				setSelectedGraphThesis(thesisId);
				return;
			}
			if (onFocusThesisOnGraph) {
				onFocusThesisOnGraph(thesisId);
			} else {
				setSelectedGraphThesis(thesisId);
			}
		},
		[selectedGraphThesisId, setSelectedGraphThesis, onFocusThesisOnGraph],
	);

	const sources = summary.sources ?? [];
	const visibleSources = showAllSources ? sources : sources.slice(0, 10);

	return (
		<div className="space-y-4">
			{/* ── Headline + Stats & Action Controls + Overview ────────── */}
			<div>
				<h2 className="text-[19px] font-semibold leading-snug tracking-[-0.015em] text-text-primary sm:text-[20px]">
					{resolveText(summary.headline)}
				</h2>
				<div className="mt-2 flex items-start justify-between gap-2">
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1 pt-0.5 text-meta text-[10px] tracking-tight tabular-nums">
						<span className="whitespace-nowrap">
							<span className="font-medium text-text-secondary">{summary.stats.findings}</span>{" "}
							{summary.stats.findings === 1 ? "finding" : "findings"}
						</span>
						<span className="whitespace-nowrap">
							<span className="font-medium text-text-secondary">{summary.stats.connections}</span>{" "}
							{summary.stats.connections === 1 ? "link" : "links"}
						</span>
						<span className="whitespace-nowrap">
							<span className="font-medium text-text-secondary">{summary.stats.theses}</span>{" "}
							{summary.stats.theses === 1 ? "thesis" : "theses"}
						</span>
						<span className="whitespace-nowrap">
							<span className="font-medium text-text-secondary">{summary.stats.agentsActive}</span>{" "}
							{summary.stats.agentsActive === 1 ? "agent" : "agents"}
						</span>
						<span className="whitespace-nowrap">
							<span className="font-medium text-text-secondary">{summary.stats.roundsCompleted}</span>{" "}
							{summary.stats.roundsCompleted === 1 ? "round" : "rounds"}
						</span>
					</div>

					<button
						type="button"
						onClick={handleCopy}
						className="inline-flex min-h-[28px] shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border bg-surface/65 px-2.5 py-1 text-[11px] font-medium text-text-secondary transition-colors hover:border-border-light hover:bg-surface hover:text-text-primary pointer-coarse:min-h-11"
						title="Copy summary as text"
						aria-label={copied ? "Copied summary" : "Copy summary"}
					>
						{copied ? <CheckIcon className="h-3 w-3 text-success" /> : <CopyIcon className="h-3 w-3" />}
						<span>{copied ? "Copied" : "Copy"}</span>
					</button>
				</div>
				<p className="mt-2.5 max-w-[68ch] text-[13.5px] leading-[1.6] text-text-secondary">
					{resolveText(summary.overview)}
				</p>
			</div>

			{/* ── Emergence & Tension Telemetry ────────────────────────── */}
			<EmergencePanel
				analytics={analytics}
				taskState={taskState}
				summary={summary}
				agentMeta={agentMeta}
				agentMap={agentMap}
				findingIndexMap={findingIndexMap}
				selectedGraphThesisId={selectedGraphThesisId}
				onFocusThesisOnGraph={handleThesisClick}
				onOpenThesis={onOpenThesis}
				onOpenFinding={onOpenFinding}
			/>

			{/* ── Theses (sibling action button — zero nested buttons) ─── */}
			{summary.theses.length > 0 && (
				<CollapsibleSection title="Theses" count={summary.theses.length} defaultOpen>
					<div className="space-y-1">
						{summary.theses.map((o) => {
							const consensusColor = CONSENSUS_COLORS[o.consensus];
							const realThesis = realTheses?.find((rt) => (o.id && rt.id === o.id) || rt.title === o.title);
							const challengeCount = realThesis?.votes.filter((v) => v.vote === "challenge").length ?? 0;
							const thesisId = o.id ?? getThesisId(o.title);
							const thesisNum = thesisId ? thesisIndexMap.get(thesisId) : undefined;
							const isSelected = thesisId != null && thesisId === selectedGraphThesisId;
							return (
								<div
									key={o.id ?? o.title}
									className={`card-interactive rounded-lg border px-3 py-2.5 ${
										isSelected
											? "border-accent-strong/40 bg-accent-strong/10 shadow-[var(--panel-rim)] hover:border-accent-strong/50"
											: "border-transparent hover:bg-surface/75"
									}`}
								>
									<button
										type="button"
										aria-pressed={isSelected}
										className="w-full cursor-pointer border-none bg-transparent p-0 text-left"
										onClick={() => handleThesisClick(thesisId)}
										onMouseEnter={() => {
											if (thesisId && !selectedGraphThesisId) setHighlight(thesisId);
										}}
										onMouseLeave={() => {
											if (!selectedGraphThesisId) setHighlight(null);
										}}
									>
										<div className="flex items-start gap-2">
											{thesisNum !== undefined && (
												<span className="mt-0.5 shrink-0 rounded bg-thesis/20 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-thesis">
													T{thesisNum}
												</span>
											)}
											<div className="min-w-0 flex-1">
												<div className="flex items-start justify-between gap-2">
													<div className="min-w-0 flex-1">
														<div className="flex flex-wrap items-center gap-1.5">
															<span className="text-[13.5px] font-medium leading-snug text-text-primary">
																{resolveText(o.title)}
															</span>
															<span className={`pill text-[10px] font-semibold ${consensusColor}`}>{o.consensus}</span>
															{challengeCount > 0 && (
																<span className="pill pill-error text-[10px] font-semibold tabular-nums">
																	<span aria-hidden="true">⚡</span> {challengeCount}{" "}
																	{challengeCount === 1 ? "challenge" : "challenges"}
																</span>
															)}
														</div>
														<div className="mt-1 text-[13px] leading-[1.55] text-text-secondary">
															{resolveText(o.oneLiner)}
														</div>
													</div>
													<ConfidenceBar value={o.confidence} className="mt-0.5" />
												</div>
											</div>
										</div>
									</button>
									{isSelected && thesisId && onOpenThesis && (
										<div className="mt-2 flex items-center justify-end gap-2 border-t border-accent-strong/15 pt-2">
											<span className="text-[11px] text-text-tertiary">Focused on graph</span>
											<button
												type="button"
												className="pill min-h-[28px] cursor-pointer border border-accent-strong/30 bg-panel px-3 py-1 text-[10.5px] font-semibold text-accent transition-colors hover:bg-surface pointer-coarse:min-h-11"
												onClick={() => onOpenThesis(thesisId)}
											>
												View full thesis details <span aria-hidden="true">&rarr;</span>
											</button>
										</div>
									)}
								</div>
							);
						})}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Recommendations ─────────────────────────────────────── */}
			{summary.recommendations.length > 0 && (
				<CollapsibleSection title="Next Steps" count={summary.recommendations.length} defaultOpen>
					<div className="space-y-1">
						{summary.recommendations.map((r) => (
							<div key={r.action} className="flex items-start gap-2.5 px-1 py-2">
								<span
									className={`pill mt-0.5 min-w-[54px] shrink-0 justify-center text-center text-[10px] font-semibold ${PRIORITY_COLORS[r.priority]}`}
								>
									{r.priority}
								</span>
								<div className="min-w-0 flex-1">
									<span className="text-[13.5px] font-medium leading-snug text-text-primary">
										{resolveText(r.action)}
									</span>
									{r.reasoning && (
										<div className="mt-0.5 text-[13px] leading-[1.55] text-text-secondary">
											{resolveText(r.reasoning)}
										</div>
									)}
								</div>
							</div>
						))}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Risks & Challenges ─────────────────────────────────── */}
			{summary.riskMatrix.length > 0 && (
				<CollapsibleSection title="Risks & Challenges" count={summary.riskMatrix.length} defaultOpen>
					<div className="space-y-1">
						{summary.riskMatrix.map((r) => {
							const sevColor =
								r.severity === "high"
									? "pill-error"
									: r.severity === "medium"
										? "pill-warning"
										: "text-text-tertiary bg-surface";
							return (
								<div key={r.title} className="flex items-start gap-2.5 px-1 py-2">
									<span
										className={`pill mt-0.5 min-w-[54px] shrink-0 justify-center text-center text-[10px] font-semibold ${sevColor}`}
									>
										{r.severity}
									</span>
									<div className="min-w-0 flex-1">
										<span className="text-[13.5px] font-medium leading-snug text-text-primary">
											{resolveText(r.title)}
										</span>
										<div className="mt-0.5 text-[13px] leading-[1.55] text-text-secondary">
											{resolveText(r.description)}
										</div>
									</div>
								</div>
							);
						})}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Key Debates ─────────────────────────────────────────── */}
			{summary.keyDebates && summary.keyDebates.length > 0 && (
				<CollapsibleSection title="Key Debates" count={summary.keyDebates.length} defaultOpen>
					<div className="space-y-2">
						{summary.keyDebates.map((d) => {
							const res: string = d.resolution;
							const resColor =
								res === "resolved"
									? "pill-success"
									: res === "unresolved" || res === "contested"
										? "pill-error"
										: "pill-warning";
							return (
								<div key={d.topic} className="flex items-start justify-between gap-2 px-1 py-1.5">
									<div className="min-w-0 flex-1">
										<div className="flex flex-wrap items-center gap-1.5">
											<span className="text-[13.5px] font-medium leading-snug text-text-primary">
												{resolveText(d.topic)}
											</span>
											<span className={`pill text-[10px] font-semibold ${resColor}`}>
												{d.resolution.replace("_", " ")}
											</span>
										</div>
										<div className="mt-0.5 text-[13px] leading-[1.55] text-text-secondary">
											{resolveText(d.summary)}
										</div>
									</div>
									<AgentDots agents={d.agents} agentMap={agentMap} className="mt-1" />
								</div>
							);
						})}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Evidence Chains (clickable findings) ────────────────── */}
			{summary.evidenceChains.length > 0 && (
				<CollapsibleSection title="Evidence Chains" count={summary.evidenceChains.length} defaultOpen={false}>
					<div className="space-y-3">
						{summary.evidenceChains.map((ec) => {
							const consensusColor = CONSENSUS_COLORS[ec.consensus];
							return (
								<div key={ec.thesisId}>
									<div className="mb-1.5 flex items-start justify-between gap-2 px-1">
										<button
											type="button"
											className="min-h-[28px] cursor-pointer py-0.5 text-left text-[13.5px] font-medium leading-snug text-text-primary transition-colors hover:text-accent pointer-coarse:min-h-10"
											onClick={() => onOpenThesis?.(ec.thesisId)}
											onMouseEnter={() => {
												if (!selectedGraphThesisId) setHighlight(ec.thesisId);
											}}
											onMouseLeave={() => {
												if (!selectedGraphThesisId) setHighlight(null);
											}}
										>
											{resolveText(ec.thesisTitle)}
										</button>
										<div className="mt-0.5 flex shrink-0 items-center gap-1.5">
											<span className={`pill text-[10px] font-semibold ${consensusColor}`}>{ec.consensus}</span>
											<ConfidenceBar value={ec.confidence} />
										</div>
									</div>

									<div className="relative ml-2 space-y-1.5 border-l border-border pl-3">
										{ec.chain.map((link) => {
											const linkColor = getAgentColor(link.agent, agentMap, theme);
											const roleLabel = link.role === "primary" ? "●" : link.role === "supporting" ? "○" : "·";
											return (
												<div key={link.findingId} className="relative flex items-start gap-1.5">
													<span
														aria-hidden="true"
														className="mt-1.5 shrink-0 text-[10px] leading-none"
														style={{ color: linkColor }}
														title={link.role}
													>
														{roleLabel}
													</span>
													<div className="min-w-0 flex-1">
														<div className="flex flex-wrap items-baseline gap-1 text-[13px] leading-[1.55]">
															<span className="text-agent-inline font-medium" style={{ color: linkColor }}>
																{getAgentLabel(link.agent, agentMap)}
															</span>
															{onOpenFinding ? (
																<button
																	type="button"
																	onClick={() => onOpenFinding(link.findingId)}
																	className="min-h-[28px] cursor-pointer border-none bg-transparent py-1 text-left text-[13px] leading-[1.55] text-text-secondary transition-colors hover:text-text-primary hover:underline pointer-coarse:min-h-10"
																>
																	{link.findingTitle}
																</button>
															) : (
																<span className="text-[13px] leading-[1.55] text-text-secondary">
																	{link.findingTitle}
																</span>
															)}
														</div>
														{link.connectionTo && (
															<span className="text-meta">
																<span aria-hidden="true">→</span> {link.connectionTo.relationship} (
																{pct(link.connectionTo.strength)}%)
															</span>
														)}
													</div>
													<span className="mt-1 shrink-0 text-meta tabular-nums">{pct(link.confidence)}%</span>
												</div>
											);
										})}
									</div>

									{ec.challengeVotes.length > 0 && (
										<div className="mt-1.5 border-t border-border pl-1 pt-1.5">
											{ec.challengeVotes.map((cv) => (
												<div
													key={`${ec.thesisId}-${cv.agent}`}
													className="flex items-start gap-1.5 text-[13px] leading-[1.55]"
												>
													<span aria-hidden="true" className="mt-1 shrink-0 text-[10px] text-error">
														⚡
													</span>
													<span
														className="shrink-0 text-agent-inline font-medium"
														style={{ color: getAgentColor(cv.agent, agentMap, theme) }}
													>
														{getAgentLabel(cv.agent, agentMap)}
													</span>
													<span className="text-text-secondary">{resolveText(cv.reasoning)}</span>
												</div>
											))}
										</div>
									)}
								</div>
							);
						})}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Themes ─────────────────────────────────────────────── */}
			{summary.themes.length > 0 && (
				<CollapsibleSection title="Themes" count={summary.themes.length} defaultOpen={false}>
					<div className="space-y-1">
						{summary.themes.map((t) => (
							<div key={t.name} className="flex items-start justify-between gap-2 px-1 py-2">
								<div className="min-w-0 flex-1">
									<div className="text-[13.5px] font-medium leading-snug text-text-primary">{resolveText(t.name)}</div>
									<div className="mt-0.5 text-[13px] leading-[1.55] text-text-secondary">
										{resolveText(t.description)}
									</div>
								</div>
								<AgentDots agents={t.agents} agentMap={agentMap} className="mt-1" />
							</div>
						))}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Debate Health ───────────────────────────────────────── */}
			<CollapsibleSection title="Debate Health" defaultOpen={false}>
				<DebateHealth
					score={summary.disagreementScore}
					confidenceDist={summary.confidenceDistribution}
					keyDebates={summary.keyDebates}
					challengeStatus={analytics.challengeStatus}
					contradictionRatio={analytics.totalConnections > 0 ? analytics.contradictionRatio : undefined}
					contradictionBand={analytics.totalConnections > 0 ? analytics.contradictionBand : undefined}
				/>
			</CollapsibleSection>

			{/* ── Tensions (with finding titles + resolution status) ─── */}
			{summary.tensionMap.length > 0 && (
				<CollapsibleSection title="Tensions & Contradictions" count={summary.tensionMap.length} defaultOpen={false}>
					<div className="space-y-2.5">
						{summary.tensionMap.map((t) => {
							const idxA = findingIndexMap.get(t.findingA.id);
							const idxB = findingIndexMap.get(t.findingB.id);
							return (
								<div key={t.id} className="flex items-start gap-2 rounded-md bg-surface/35 px-2.5 py-2">
									<svg
										aria-hidden="true"
										width="14"
										height="14"
										viewBox="0 0 24 24"
										fill="none"
										stroke="var(--color-warning)"
										strokeWidth="2"
										strokeLinecap="round"
										strokeLinejoin="round"
										className="mt-0.5 shrink-0"
									>
										<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
										<line x1="12" y1="9" x2="12" y2="13" />
										<line x1="12" y1="17" x2="12.01" y2="17" />
									</svg>
									<div className="min-w-0 flex-1 space-y-1">
										<div className="flex flex-wrap items-center gap-1.5 text-[12px] leading-snug">
											<span
												className="text-agent-inline font-medium"
												style={{ color: getAgentColor(t.findingA.agent, agentMap, theme) }}
											>
												{getAgentLabel(t.findingA.agent, agentMap)}
											</span>
											<span className="text-text-quaternary">vs</span>
											<span
												className="text-agent-inline font-medium"
												style={{ color: getAgentColor(t.findingB.agent, agentMap, theme) }}
											>
												{getAgentLabel(t.findingB.agent, agentMap)}
											</span>
											<span className="pill pill-warning text-[10px] font-semibold">{t.relationship}</span>
											{t.resolution && (
												<span className="pill pill-success text-[10px] font-semibold">{t.resolution}</span>
											)}
										</div>
										<div className="flex flex-col gap-1 text-[12px]">
											{onOpenFinding ? (
												<>
													<button
														type="button"
														onClick={() => onOpenFinding(t.findingA.id)}
														className="flex min-h-[28px] w-full cursor-pointer items-center border-none bg-transparent py-1 text-left text-text-secondary hover:text-text-primary hover:underline pointer-coarse:min-h-10"
													>
														<span>
															{idxA !== undefined ? `#${idxA}` : "A"}: {t.findingA.title}
														</span>
													</button>
													<button
														type="button"
														onClick={() => onOpenFinding(t.findingB.id)}
														className="flex min-h-[28px] w-full cursor-pointer items-center border-none bg-transparent py-1 text-left text-text-secondary hover:text-text-primary hover:underline pointer-coarse:min-h-10"
													>
														<span>
															{idxB !== undefined ? `#${idxB}` : "B"}: {t.findingB.title}
														</span>
													</button>
												</>
											) : (
												<>
													<div className="text-text-secondary">
														{idxA !== undefined ? `#${idxA}` : "A"}: {t.findingA.title}
													</div>
													<div className="text-text-secondary">
														{idxB !== undefined ? `#${idxB}` : "B"}: {t.findingB.title}
													</div>
												</>
											)}
										</div>
										<div className="text-[12.5px] leading-snug text-text-tertiary">{resolveText(t.reasoning)}</div>
									</div>
								</div>
							);
						})}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Agent Contributions ────────────────────────────────── */}
			{summary.agentBreakdown && summary.agentBreakdown.length > 0 && (
				<CollapsibleSection title="Agent Contributions" count={summary.agentBreakdown.length} defaultOpen={false}>
					<div className="space-y-2">
						{summary.agentBreakdown.map((ab) => {
							const color = getAgentColor(ab.agentId, agentMap, theme);
							const cardBody = (
								<>
									<div className="flex items-center justify-between gap-2">
										<div className="flex min-w-0 items-center gap-2">
											<span aria-hidden="true" className="status-dot shrink-0" style={{ color }} />
											<span className="truncate text-[12.5px] font-semibold" style={{ color }}>
												{getAgentLabel(ab.agentId, agentMap)}
											</span>
											<span className="truncate text-[11px] text-text-quaternary">{ab.role}</span>
										</div>
										<ConfidenceBar value={ab.avgConfidence} />
									</div>
									<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
										<span>
											{ab.findingsCount} {ab.findingsCount === 1 ? "finding" : "findings"}
										</span>
										<span>
											{ab.connectionsCount} {ab.connectionsCount === 1 ? "link" : "links"}
										</span>
										{ab.thesesCreated > 0 && (
											<span>
												{ab.thesesCreated} {ab.thesesCreated === 1 ? "thesis" : "theses"}
											</span>
										)}
										{(ab.votesSupport > 0 || ab.votesChallenge > 0) && (
											<span>
												<span className="sr-only">
													{ab.votesSupport} supporting, {ab.votesChallenge} challenging
												</span>
												<span aria-hidden="true" className="text-success">
													▲{ab.votesSupport}
												</span>{" "}
												<span aria-hidden="true" className="text-error">
													▼{ab.votesChallenge}
												</span>
											</span>
										)}
									</div>
									{ab.categories.length > 0 && (
										<div className="mt-1.5 flex flex-wrap gap-1">
											{ab.categories.slice(0, 5).map((cat) => (
												<span key={cat} className="rounded bg-chip px-1.5 py-0.5 text-[10px] text-text-quaternary">
													{cat}
												</span>
											))}
										</div>
									)}
								</>
							);

							if (onOpenAgent) {
								return (
									<button
										key={ab.agentId}
										type="button"
										onClick={() => onOpenAgent(ab.agentId)}
										className="card-interactive block w-full cursor-pointer rounded-lg border border-border bg-surface/55 px-3 py-2.5 text-left hover:bg-surface"
									>
										{cardBody}
									</button>
								);
							}

							return (
								<div key={ab.agentId} className="rounded-lg border border-border bg-surface/55 px-3 py-2.5">
									{cardBody}
								</div>
							);
						})}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Blind Spots ────────────────────────────────────────── */}
			{summary.blindSpots && summary.blindSpots.length > 0 && (
				<CollapsibleSection title="Blind Spots" count={summary.blindSpots.length} defaultOpen={false}>
					<div className="space-y-2">
						{summary.blindSpots.map((bs) => (
							<div key={bs.topic} className="space-y-1.5 rounded-lg border border-border bg-surface/55 px-3 py-2.5">
								<div className="text-[13.5px] font-medium leading-snug text-text-primary">{resolveText(bs.topic)}</div>
								<p className="text-[13px] leading-[1.55] text-text-secondary">{resolveText(bs.impact)}</p>
								<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-text-quaternary">
									{bs.coveredBy.length > 0 && (
										<span className="inline-flex items-center gap-1.5">
											<span>Covered:</span>
											<AgentDots agents={bs.coveredBy} agentMap={agentMap} />
										</span>
									)}
									{bs.missedBy.length > 0 && (
										<span className="inline-flex items-center gap-1.5">
											<span>Missed:</span>
											<AgentDots agents={bs.missedBy} agentMap={agentMap} />
										</span>
									)}
								</div>
							</div>
						))}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Key Sources ────────────────────────────────────────── */}
			{sources.length > 0 && (
				<CollapsibleSection title="Key Sources" count={sources.length} defaultOpen={false}>
					<div className="space-y-1.5">
						{visibleSources.map((src) => {
							const displayTitle = formatSourceDisplayTitle(src.title, src.url);
							return (
								<div
									key={src.url}
									className="flex items-center justify-between gap-2 rounded-md bg-surface/35 px-2.5 py-1.5 text-[12px]"
								>
									{isSafeHttpUrl(src.url) ? (
										<a
											href={src.url.trim()}
											target="_blank"
											rel="noopener noreferrer"
											className="flex min-h-[28px] min-w-0 flex-1 items-center text-accent hover:underline pointer-coarse:min-h-10"
											title={src.url}
										>
											<span className="truncate">{displayTitle}</span>
										</a>
									) : (
										<span className="min-w-0 flex-1 truncate text-text-secondary">{displayTitle}</span>
									)}
									<AgentDots agents={src.citedBy} agentMap={agentMap} />
								</div>
							);
						})}
						{sources.length > 10 && (
							<button
								type="button"
								aria-expanded={showAllSources}
								onClick={() => setShowAllSources((v) => !v)}
								className="inline-flex min-h-[28px] cursor-pointer items-center border-none bg-transparent px-1 py-1 text-[11.5px] font-medium text-accent hover:underline pointer-coarse:min-h-11"
							>
								{showAllSources ? "Show fewer sources" : `Show all ${sources.length} sources`}
							</button>
						)}
					</div>
				</CollapsibleSection>
			)}

			{/* ── Narrative Timeline ─────────────────────────────────── */}
			{summary.narrative.length > 0 && (
				<CollapsibleSection title="Collaboration Timeline" count={summary.narrative.length} defaultOpen={false}>
					<NarrativeTimeline
						events={summary.narrative}
						agentMap={agentMap}
						findings={findings}
						findingIndexMap={findingIndexMap}
					/>
				</CollapsibleSection>
			)}
		</div>
	);
});
