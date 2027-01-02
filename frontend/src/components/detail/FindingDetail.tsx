import { useCallback, useMemo } from "react";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { useTheme } from "../../hooks/useTheme";
import { buildAgentMap, getAgentColor, getAgentLabel } from "../../lib/agents";
import { getRelationshipColors, RELATIONSHIP_ICONS, RELATIONSHIP_TEXT_COLORS } from "../../lib/constants";
import { buildFindingIndexMap, resolveFindingUuidMentions } from "../../lib/emergence-analytics";
import { humanizeToken, isSafeHttpUrl, pct, roundName } from "../../lib/format";
import { buildRouteURL } from "../../lib/router";
import { useAppStore } from "../../lib/store";
import type { Connection, Finding } from "../../lib/types";
import { ConfidenceRing } from "../common/ConfidenceMeter";
import { Drawer } from "../common/Drawer";
import { CheckIcon, CopyIcon } from "../common/Icons";
import { CollapsibleSection } from "../summary/CollapsibleSection";
import { DrawerBackButton } from "./DrawerBackButton";

interface Props {
	taskId?: string;
	finding: Finding;
	allFindings: Finding[];
	allConnections: Connection[];
	onClose: () => void;
	onOpenFinding: (findingId: string) => void;
	onFocusOnGraph?: (findingId: string) => void;
	canGoBack?: boolean;
	backLabel?: string;
	onGoBack?: () => void;
}

export function FindingDetail({
	taskId,
	finding,
	allFindings,
	allConnections,
	onClose,
	onOpenFinding,
	onFocusOnGraph,
	canGoBack,
	backLabel,
	onGoBack,
}: Props) {
	const agentMeta = useAppStore((s) => s.agentMeta);
	const selectedTaskId = useAppStore((s) => s.selectedTaskId);
	const activeGraphState = useAppStore((s) => s.activeGraphState);
	const archivedState = useAppStore((s) => s.archivedState);
	const replayMode = useAppStore((s) => s.replayMode);
	const resolvedTaskId = taskId ?? selectedTaskId;

	const liveSource = useMemo(() => {
		if (activeGraphState?.findings.some((f) => f.id === finding.id)) {
			return activeGraphState;
		}
		if (
			!replayMode &&
			archivedState &&
			resolvedTaskId &&
			archivedState.taskId === resolvedTaskId &&
			archivedState.findings.some((f) => f.id === finding.id)
		) {
			return archivedState;
		}
		return null;
	}, [activeGraphState, archivedState, replayMode, resolvedTaskId, finding.id]);

	const effectiveFindings = liveSource?.findings ?? allFindings;
	const effectiveConnections = liveSource?.connections ?? allConnections;
	const liveFinding = useMemo(
		() => effectiveFindings.find((f) => f.id === finding.id) ?? finding,
		[effectiveFindings, finding],
	);

	const agentMap = useMemo(() => buildAgentMap(agentMeta), [agentMeta]);
	const findingIndexMap = useMemo(() => buildFindingIndexMap(effectiveFindings), [effectiveFindings]);
	const findingNumber = findingIndexMap.get(liveFinding.id);

	const relatedConnections = useMemo(() => {
		return effectiveConnections.filter(
			(c) => c.from_finding_id === liveFinding.id || c.to_finding_id === liveFinding.id,
		);
	}, [effectiveConnections, liveFinding.id]);

	const findingsMap = useMemo(() => {
		const map = new Map<string, Finding>();
		for (const f of effectiveFindings) map.set(f.id, f);
		return map;
	}, [effectiveFindings]);

	const parentFinding = liveFinding.parent_finding_id ? (findingsMap.get(liveFinding.parent_finding_id) ?? null) : null;

	const childFindings = useMemo(() => {
		return effectiveFindings.filter((f) => f.parent_finding_id === liveFinding.id);
	}, [effectiveFindings, liveFinding.id]);

	const { copied, triggerCopy } = useCopyFeedback(liveFinding.id);

	const handleCopyLink = useCallback(() => {
		const path = resolvedTaskId ? buildRouteURL({ taskId: resolvedTaskId, finding: liveFinding.id }) : "/";
		const url = typeof window !== "undefined" ? `${window.location.origin}${path}` : path;
		void triggerCopy(url, "Link copied to clipboard", "Could not copy link");
	}, [resolvedTaskId, liveFinding.id, triggerCopy]);

	const { theme } = useTheme();
	const relColors = useMemo(() => getRelationshipColors(theme), [theme]);
	const agentColor = getAgentColor(liveFinding.agent_id, agentMap, theme);
	const agentLabel = getAgentLabel(liveFinding.agent_id, agentMap);

	const headerStart = canGoBack && onGoBack ? <DrawerBackButton label={backLabel} onClick={onGoBack} /> : undefined;

	const hero = (
		<div className="relative px-6 pb-5 pt-2">
			<div className="mb-3 flex flex-wrap items-center gap-2">
				{findingNumber !== undefined && (
					<span className="rounded-md bg-chip px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-text-secondary">
						#{findingNumber}
					</span>
				)}
				<span
					className="flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide"
					style={{
						color: agentColor,
						background: `color-mix(in srgb, ${agentColor} 10%, transparent)`,
					}}
				>
					<span
						aria-hidden="true"
						className="inline-block h-1.5 w-1.5 rounded-full"
						style={{ background: agentColor }}
					/>
					{agentLabel}
				</span>
				<span className="rounded-md bg-chip px-2 py-0.5 text-[11px] tabular-nums text-text-tertiary">
					{roundName(liveFinding.round)}
				</span>
				{liveFinding.category && (
					<span className="rounded-md bg-chip px-2 py-0.5 text-[11px] text-text-quaternary">
						{liveFinding.category}
					</span>
				)}
			</div>

			<div className="flex items-start gap-4">
				<div className="min-w-0 flex-1">
					<h2 className="text-[17px] font-semibold leading-snug text-text-primary">{liveFinding.title}</h2>
					{liveFinding.tags.length > 0 && (
						<div className="mt-2 flex flex-wrap gap-1.5">
							{liveFinding.tags.slice(0, 5).map((tag) => (
								<span
									key={tag}
									className="rounded-md border border-border bg-chip-subtle px-2 py-0.5 text-[10px] text-text-quaternary"
								>
									{humanizeToken(tag)}
								</span>
							))}
						</div>
					)}
					<div className="mt-3 flex flex-wrap items-center gap-1.5">
						{onFocusOnGraph && (
							<button
								type="button"
								onClick={() => onFocusOnGraph(liveFinding.id)}
								className="inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface/70 px-2.5 py-1 text-[11.5px] font-medium text-text-secondary transition-colors hover:border-accent/40 hover:bg-surface hover:text-text-primary pointer-coarse:min-h-11"
							>
								<svg
									aria-hidden="true"
									width="12"
									height="12"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
								>
									<circle cx="12" cy="12" r="3" />
									<path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
								</svg>
								Focus on Graph
							</button>
						)}
						{resolvedTaskId && (
							<button
								type="button"
								onClick={handleCopyLink}
								className="inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface/70 px-2.5 py-1 text-[11.5px] font-medium text-text-secondary transition-colors hover:border-border-light hover:bg-surface hover:text-text-primary pointer-coarse:min-h-11"
							>
								{copied ? <CheckIcon className="h-3 w-3 text-success" /> : <CopyIcon className="h-3 w-3" />}
								<span>{copied ? "Copied" : "Copy Link"}</span>
							</button>
						)}
					</div>
				</div>
				<ConfidenceRing value={liveFinding.confidence} color={agentColor} />
			</div>
		</div>
	);

	return (
		<Drawer
			onClose={onClose}
			onEscape={canGoBack && onGoBack ? onGoBack : undefined}
			headerStart={headerStart}
			scrollKey={liveFinding.id}
			hero={hero}
			accent={agentColor}
			label={liveFinding.title}
		>
			<div className="flex flex-col gap-1">
				{liveFinding.description && (
					<div className="mb-2">
						<p className="text-[13.5px] leading-[1.75] text-text-secondary">
							{resolveFindingUuidMentions(liveFinding.description, effectiveFindings, findingIndexMap)}
						</p>
					</div>
				)}

				{liveFinding.references.length > 0 && (
					<CollapsibleSection title="References" count={liveFinding.references.length} divider>
						<div className="grid grid-cols-1 gap-1.5 pb-2 sm:grid-cols-2">
							{liveFinding.references.map((ref) => {
								let hostname = "";
								try {
									hostname = ref.url ? new URL(ref.url).hostname.replace(/^www\./, "") : "";
								} catch {
									hostname = ref.url ?? "";
								}
								const normalizedTitle = ref.title
									.trim()
									.toLowerCase()
									.replace(/^www\./, "");
								const showHostname = Boolean(hostname) && normalizedTitle !== hostname.toLowerCase();
								const key = `${ref.url ?? ""}-${ref.title}`;
								const hasSnippet = Boolean(ref.snippet);

								if (isSafeHttpUrl(ref.url)) {
									return (
										<a
											key={key}
											href={ref.url.trim()}
											target="_blank"
											rel="noopener noreferrer"
											title={ref.title}
											className={`group flex min-h-[32px] min-w-0 ${hasSnippet ? "items-start sm:col-span-2" : "items-center"} gap-2 rounded-md border border-border bg-chip-subtle px-2.5 py-1.5 transition-colors hover:border-border-light hover:bg-chip pointer-coarse:min-h-11`}
										>
											{hostname && (
												<span
													aria-hidden="true"
													className={`${hasSnippet ? "mt-0.5" : ""} flex h-5 w-5 shrink-0 items-center justify-center rounded bg-chip font-mono text-[10px] font-bold uppercase text-text-tertiary`}
												>
													{hostname.charAt(0)}
												</span>
											)}
											<span className="min-w-0 flex-1">
												<span className="block truncate text-[12px] font-medium text-accent group-hover:underline">
													{ref.title}
												</span>
												{ref.snippet && (
													<span className="mt-0.5 block line-clamp-2 text-[11px] leading-relaxed text-text-quaternary">
														{ref.snippet}
													</span>
												)}
												{showHostname && (
													<span className="block truncate text-[10px] text-text-quaternary">{hostname}</span>
												)}
											</span>
											<span
												aria-hidden="true"
												className="shrink-0 text-[11px] text-text-quaternary transition-colors group-hover:text-text-secondary"
											>
												&#8599;
											</span>
										</a>
									);
								}

								return (
									<div
										key={key}
										className={`flex min-w-0 ${hasSnippet ? "items-start sm:col-span-2" : "items-center"} gap-2 rounded-md border border-border bg-chip-subtle px-2.5 py-1.5`}
									>
										{hostname && (
											<span
												aria-hidden="true"
												className={`${hasSnippet ? "mt-0.5" : ""} flex h-5 w-5 shrink-0 items-center justify-center rounded bg-chip font-mono text-[10px] font-bold uppercase text-text-tertiary`}
											>
												{hostname.charAt(0)}
											</span>
										)}
										<div className="min-w-0 flex-1">
											<span className="block truncate text-[12px] font-medium text-text-primary">{ref.title}</span>
											{ref.snippet && (
												<p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-text-quaternary">
													{ref.snippet}
												</p>
											)}
											{showHostname && (
												<span className="block truncate text-[10px] text-text-quaternary">{hostname}</span>
											)}
										</div>
									</div>
								);
							})}
						</div>
					</CollapsibleSection>
				)}

				{parentFinding && (
					<CollapsibleSection title="Reacting to" divider>
						<div className="pb-2">
							<button
								type="button"
								className="card-interactive w-full cursor-pointer rounded-md border border-border bg-chip-subtle px-4 py-3 text-left hover:bg-chip"
								style={{ borderLeftWidth: 3, borderLeftColor: getAgentColor(parentFinding.agent_id, agentMap, theme) }}
								onClick={() => onOpenFinding(parentFinding.id)}
							>
								<div className="flex items-center justify-between gap-2">
									<div className="flex items-center gap-1.5">
										{findingIndexMap.get(parentFinding.id) !== undefined && (
											<span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-text-secondary">
												#{findingIndexMap.get(parentFinding.id)}
											</span>
										)}
										<span
											className="text-[11px] font-bold uppercase tracking-wide"
											style={{ color: getAgentColor(parentFinding.agent_id, agentMap, theme) }}
										>
											{getAgentLabel(parentFinding.agent_id, agentMap)}
										</span>
									</div>
									<span className="font-mono text-[11px] tabular-nums text-text-quaternary">
										{pct(parentFinding.confidence)}%
									</span>
								</div>
								<p className="mt-1 text-[13px] leading-snug text-text-secondary">{parentFinding.title}</p>
							</button>
						</div>
					</CollapsibleSection>
				)}

				{relatedConnections.length > 0 && (
					<CollapsibleSection title="Connections" count={relatedConnections.length} divider>
						<div className="flex flex-col gap-2 pb-2">
							{relatedConnections.map((conn) => {
								const isSource = conn.from_finding_id === liveFinding.id;
								const otherId = isSource ? conn.to_finding_id : conn.from_finding_id;
								const otherFinding = findingsMap.get(otherId);
								const otherNum = otherFinding ? findingIndexMap.get(otherFinding.id) : undefined;
								const otherColor = otherFinding
									? getAgentColor(otherFinding.agent_id, agentMap, theme)
									: "var(--color-border-light)";
								const relColor = relColors[conn.relationship] ?? "var(--color-text-tertiary)";

								const connBody = (
									<>
										<div className="mb-1.5 flex items-center justify-between gap-2">
											<div className="flex flex-wrap items-center gap-1.5">
												<span
													className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${RELATIONSHIP_TEXT_COLORS[conn.relationship] ?? "text-text-tertiary"}`}
													style={{
														background: `color-mix(in srgb, ${relColor} 10%, transparent)`,
														border: `1px solid color-mix(in srgb, ${relColor} 18%, transparent)`,
													}}
												>
													<span aria-hidden="true">{RELATIONSHIP_ICONS[conn.relationship]}</span> {conn.relationship}
												</span>
												<span aria-hidden="true" className="text-[10px] text-text-quaternary">
													{isSource ? "\u2192" : "\u2190"}
												</span>
												{otherNum !== undefined && (
													<span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-text-secondary">
														#{otherNum}
													</span>
												)}
												{otherFinding ? (
													<span className="text-[11px] font-bold uppercase tracking-wide" style={{ color: otherColor }}>
														{getAgentLabel(otherFinding.agent_id, agentMap)}
													</span>
												) : (
													<span className="text-[11px] font-medium italic text-text-quaternary">
														{replayMode ? "Not yet revealed" : "Unavailable finding"}
													</span>
												)}
											</div>
											<span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-text-quaternary">
												{pct(conn.strength)}%
											</span>
										</div>
										{otherFinding && (
											<p className="text-[13px] leading-snug text-text-secondary">{otherFinding.title}</p>
										)}
										{conn.reasoning && (
											<p className="mt-1 text-[12px] leading-relaxed text-text-quaternary">
												{resolveFindingUuidMentions(conn.reasoning, effectiveFindings, findingIndexMap)}
											</p>
										)}
									</>
								);

								if (!otherFinding) {
									return (
										<div
											key={conn.id}
											className="w-full rounded-md border border-border bg-chip-subtle px-4 py-3 text-left"
											style={{ borderLeftWidth: 3, borderLeftColor: otherColor }}
										>
											{connBody}
										</div>
									);
								}

								return (
									<button
										type="button"
										key={conn.id}
										className="card-interactive group w-full cursor-pointer rounded-md border border-border bg-chip-subtle px-4 py-3 text-left hover:bg-chip"
										style={{ borderLeftWidth: 3, borderLeftColor: otherColor }}
										onClick={() => onOpenFinding(otherId)}
									>
										{connBody}
									</button>
								);
							})}
						</div>
					</CollapsibleSection>
				)}

				{childFindings.length > 0 && (
					<CollapsibleSection title="Reactions" count={childFindings.length} divider>
						<div className="flex flex-col gap-1.5 pb-2">
							{childFindings.map((child) => {
								const childColor = getAgentColor(child.agent_id, agentMap, theme);
								const childNum = findingIndexMap.get(child.id);
								return (
									<button
										type="button"
										key={child.id}
										className="card-interactive w-full cursor-pointer rounded-md border border-border bg-chip-subtle px-4 py-2.5 text-left hover:bg-chip"
										style={{ borderLeftWidth: 3, borderLeftColor: childColor }}
										onClick={() => onOpenFinding(child.id)}
									>
										<div className="flex items-center justify-between gap-2">
											<div className="flex items-center gap-1.5">
												{childNum !== undefined && (
													<span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-text-secondary">
														#{childNum}
													</span>
												)}
												<span className="text-[11px] font-bold uppercase tracking-wide" style={{ color: childColor }}>
													{getAgentLabel(child.agent_id, agentMap)}
												</span>
											</div>
											<span className="font-mono text-[11px] tabular-nums text-text-quaternary">
												R{child.round} · {pct(child.confidence)}%
											</span>
										</div>
										<p className="mt-0.5 text-[13px] leading-snug text-text-secondary">{child.title}</p>
									</button>
								);
							})}
						</div>
					</CollapsibleSection>
				)}
			</div>
		</Drawer>
	);
}
