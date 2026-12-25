import { useMemo } from "react";
import { buildAgentMap, getAgentColor } from "../../lib/agents";
import { resolveFindingUuidMentions } from "../../lib/emergence-analytics";
import type { AgentMeta, Finding, ThesisVote } from "../../lib/types";
import { AgentMention } from "../summary/AgentMention";

interface Props {
	votes: ThesisVote[];
	evidenceFindings?: Finding[];
	findingIndexMap?: Map<string, number>;
	agentMeta?: AgentMeta[];
	onOpenFinding?: (findingId: string) => void;
}

export function VotesSection({ votes, evidenceFindings = [], findingIndexMap, agentMeta = [], onOpenFinding }: Props) {
	const agentMap = useMemo(() => buildAgentMap(agentMeta), [agentMeta]);
	const findingMap = useMemo(() => new Map(evidenceFindings.map((f) => [f.id, f])), [evidenceFindings]);

	return (
		<div className="flex flex-col gap-2">
			{votes.map((v) => {
				const color = getAgentColor(v.agent_id, agentMap);
				const reasoning = resolveFindingUuidMentions(v.reasoning, evidenceFindings, findingIndexMap);
				return (
					<div
						key={`${v.agent_id}-${v.vote}`}
						className="rounded-md border border-border/30 border-l-[3px] bg-white/[0.015] px-4 py-3"
						style={{ borderLeftColor: color }}
					>
						<div className="mb-1.5 flex items-center justify-between text-[12px]">
							<AgentMention agent={v.agent_id} agentMap={agentMap} />
							<span
								className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold ${v.vote === "support" ? "pill-success" : "pill-error"}`}
							>
								<span aria-hidden="true">{v.vote === "support" ? "\u25B2" : "\u25BC"}</span>
								<span>{v.vote === "support" ? "Support" : "Challenge"}</span>
							</span>
						</div>
						<p className="text-[13px] leading-relaxed text-text-secondary">{reasoning}</p>
						{v.supporting_evidence && v.supporting_evidence.length > 0 && (
							<div className="mt-2 flex flex-wrap items-center gap-1.5">
								<span className="shrink-0 font-mono text-[10px] text-text-quaternary">Based on:</span>
								{v.supporting_evidence.map((fid) => {
									const f = findingMap.get(fid);
									const findingNum = findingIndexMap?.get(fid);
									const inner = f ? (
										<>
											{findingNum !== undefined && (
												<span className="shrink-0 font-mono text-[10px] font-semibold tabular-nums text-text-secondary">
													#{findingNum}
												</span>
											)}
											<AgentMention agent={f.agent_id} agentMap={agentMap} />
											<span className="max-w-[160px] truncate text-text-quaternary">{f.title}</span>
										</>
									) : findingNum !== undefined ? (
										<span className="font-mono text-text-quaternary">#{findingNum}</span>
									) : (
										<span className="italic text-text-quaternary">Unlinked finding</span>
									);

									if (f && onOpenFinding) {
										return (
											<button
												key={fid}
												type="button"
												onClick={() => onOpenFinding(fid)}
												className="inline-flex min-h-[28px] cursor-pointer items-center gap-1.5 rounded-md border border-transparent bg-white/[0.04] px-2 py-1 text-[10px] transition-colors hover:border-border-light hover:bg-white/[0.08] pointer-coarse:min-h-10"
												title={`${f.title} (${f.agent_id})`}
											>
												{inner}
											</button>
										);
									}

									return (
										<span
											key={fid}
											className="inline-flex min-h-[28px] items-center gap-1.5 rounded-md bg-white/[0.04] px-2 py-1 text-[10px] pointer-coarse:min-h-10"
											title={
												f
													? `${f.title} (${f.agent_id})`
													: findingNum !== undefined
														? `Finding #${findingNum}`
														: "Unlinked finding"
											}
										>
											{inner}
										</span>
									);
								})}
							</div>
						)}
					</div>
				);
			})}
		</div>
	);
}
