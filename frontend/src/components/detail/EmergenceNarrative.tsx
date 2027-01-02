import { useMemo } from "react";
import { useTheme } from "../../hooks/useTheme";
import { buildAgentMap, getAgentColor, getAgentShortLabel } from "../../lib/agents";
import { getRelationshipColors } from "../../lib/constants";
import { buildFindingIndexMap } from "../../lib/emergence-analytics";
import type { AgentId, AgentMeta, Connection, EvidenceItem, Finding } from "../../lib/types";
import { AgentMention } from "../summary/AgentMention";
import { cleanEvidenceReasoning } from "./formatReasoning";

interface Props {
	findings: Finding[];
	allFindings?: Finding[];
	findingIndexMap?: Map<string, number>;
	connections: Connection[];
	evidenceItems: EvidenceItem[];
	agentMeta?: AgentMeta[];
	onOpenFinding?: (findingId: string) => void;
}

export function EmergenceNarrative({
	findings,
	allFindings,
	findingIndexMap: findingIndexMapProp,
	connections,
	evidenceItems,
	agentMeta = [],
	onOpenFinding,
}: Props) {
	const { theme } = useTheme();
	const relColors = useMemo(() => getRelationshipColors(theme), [theme]);
	const agentMap = useMemo(() => buildAgentMap(agentMeta), [agentMeta]);
	const sorted = useMemo(
		() => [...findings].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()),
		[findings],
	);

	const agents = useMemo(() => {
		const set = new Set<AgentId>();
		for (const f of findings) set.add(f.agent_id);
		return [...set];
	}, [findings]);

	const findingById = useMemo(() => new Map(findings.map((f) => [f.id, f])), [findings]);
	const lookupFindings = useMemo(() => (allFindings?.length ? allFindings : findings), [allFindings, findings]);
	const findingIndexMap = useMemo(
		() =>
			findingIndexMapProp && findingIndexMapProp.size > 0 ? findingIndexMapProp : buildFindingIndexMap(lookupFindings),
		[findingIndexMapProp, lookupFindings],
	);

	const evidenceReasoningMap = useMemo(() => {
		const map = new Map<string, string>();
		for (const item of evidenceItems) {
			if (!item.reasoning) continue;
			const cleaned = cleanEvidenceReasoning(
				item.reasoning,
				findingById.get(item.finding_id),
				lookupFindings,
				findingIndexMap,
			);
			if (cleaned) map.set(item.finding_id, cleaned);
		}
		return map;
	}, [evidenceItems, findingById, lookupFindings, findingIndexMap]);

	const findingIds = useMemo(() => new Set(findings.map((f) => f.id)), [findings]);
	const interConnections = useMemo(
		() => connections.filter((c) => findingIds.has(c.from_finding_id) && findingIds.has(c.to_finding_id)),
		[connections, findingIds],
	);
	const crossAgentConnections = useMemo(
		() =>
			interConnections.filter((c) => {
				const from = findingById.get(c.from_finding_id);
				const to = findingById.get(c.to_finding_id);
				return Boolean(from && to && from.agent_id !== to.agent_id);
			}),
		[interConnections, findingById],
	);

	return (
		<div>
			<div className="mb-2 flex items-center gap-2">
				<h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">How This Emerged</h3>
				<span aria-hidden="true" className="flex-1 border-b border-border" />
			</div>

			<div className="relative ml-2 border-l border-border pl-4">
				{sorted.map((finding) => {
					const color = getAgentColor(finding.agent_id, agentMap, theme);
					const findingNum = findingIndexMap.get(finding.id);
					const incomingConns = interConnections.filter(
						(c) =>
							(c.to_finding_id === finding.id && findingIds.has(c.from_finding_id)) ||
							(c.from_finding_id === finding.id && findingIds.has(c.to_finding_id)),
					);
					const seenLinks = new Set<string>();
					const uniqueLinkedConns: Array<{ conn: Connection; other: Finding }> = [];
					for (const conn of incomingConns) {
						const other =
							conn.from_finding_id === finding.id
								? findingById.get(conn.to_finding_id)
								: findingById.get(conn.from_finding_id);
						if (!other) continue;
						const dedupeKey = `${conn.relationship}:${other.id}`;
						if (seenLinks.has(dedupeKey)) continue;
						seenLinks.add(dedupeKey);
						uniqueLinkedConns.push({ conn, other });
					}
					const reasoning = evidenceReasoningMap.get(finding.id);

					return (
						<div key={finding.id} className="relative mb-3 last:mb-0">
							<span
								aria-hidden="true"
								className="absolute -left-[21.5px] top-1 h-2.5 w-2.5 rounded-full border-2 border-current bg-drawer"
								style={{ color }}
							/>

							<div className="flex items-center gap-1.5 text-[12px]">
								<AgentMention agent={finding.agent_id} agentMap={agentMap} />
								{findingNum !== undefined && (
									<span className="font-mono text-[10px] font-semibold tabular-nums text-text-secondary">
										#{findingNum}
									</span>
								)}
								<span className="font-mono text-[10px] tabular-nums text-text-quaternary">R{finding.round}</span>
							</div>

							{onOpenFinding ? (
								<button
									type="button"
									onClick={() => onOpenFinding(finding.id)}
									className="mt-0.5 flex min-h-[28px] w-full cursor-pointer items-center border-none bg-transparent py-1 text-left text-[13px] leading-snug text-text-secondary transition-colors hover:text-text-primary hover:underline pointer-coarse:min-h-10"
								>
									<span>{finding.title}</span>
								</button>
							) : (
								<p className="mt-0.5 text-[13px] leading-snug text-text-secondary">{finding.title}</p>
							)}

							{reasoning && <p className="mt-0.5 text-[12px] italic leading-snug text-text-tertiary">{reasoning}</p>}

							{uniqueLinkedConns.length > 0 && (
								<div className="mt-1 flex flex-wrap gap-1.5">
									{uniqueLinkedConns.map(({ conn, other }) => {
										const relColor = relColors[conn.relationship] ?? "var(--color-text-quaternary)";
										const otherNum = findingIndexMap.get(other.id);
										const pillStyle = {
											background: `color-mix(in srgb, ${relColor} 8%, transparent)`,
											color: relColor,
											border: `1px solid color-mix(in srgb, ${relColor} 15%, transparent)`,
										};
										const pillBody = (
											<>
												<span>{conn.relationship}</span>
												{otherNum !== undefined && (
													<span className="font-mono text-[9.5px] font-semibold tabular-nums">#{otherNum}</span>
												)}
												<span
													className="font-semibold"
													style={{ color: getAgentColor(other.agent_id, agentMap, theme) }}
												>
													{getAgentShortLabel(other.agent_id, agentMap)}
												</span>
											</>
										);
										return onOpenFinding ? (
											<button
												key={conn.id}
												type="button"
												onClick={() => onOpenFinding(other.id)}
												className="inline-flex min-h-[28px] cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-medium transition-opacity hover:opacity-85 pointer-coarse:min-h-10"
												style={pillStyle}
												title={other.title}
											>
												{pillBody}
											</button>
										) : (
											<span
												key={conn.id}
												className="inline-flex min-h-[28px] items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-medium pointer-coarse:min-h-10"
												style={pillStyle}
												title={other.title}
											>
												{pillBody}
											</span>
										);
									})}
								</div>
							)}
						</div>
					);
				})}
			</div>

			<p className="mt-3 rounded-md border border-border bg-chip-subtle px-3 py-2.5 text-[12px] leading-relaxed text-text-secondary">
				{agents.map((a, i) => (
					<span key={a}>
						{i > 0 && <span className="text-text-quaternary">{i === agents.length - 1 ? " & " : ", "}</span>}
						<AgentMention agent={a} agentMap={agentMap} />
					</span>
				))}{" "}
				<span className="text-text-tertiary">
					{crossAgentConnections.length > 0 ? (
						<>
							contributed independently, then connected through{" "}
							<span className="tabular-nums">{crossAgentConnections.length}</span> cross-agent link
							{crossAgentConnections.length !== 1 ? "s" : ""}
						</>
					) : interConnections.length > 0 ? (
						<>
							contributed independently, connected through{" "}
							<span className="tabular-nums">{interConnections.length}</span> internal link
							{interConnections.length !== 1 ? "s" : ""}
						</>
					) : (
						"contributed independent evidence converging on this thesis"
					)}
				</span>
			</p>
		</div>
	);
}
