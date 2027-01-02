import { useTheme } from "../../hooks/useTheme";
import type { AgentMap } from "../../lib/agents";
import { getAgentColor, getAgentLabel } from "../../lib/agents";
import { resolveFindingUuidMentions } from "../../lib/emergence-analytics";
import type { Finding, NarrativeEvent } from "../../lib/types";

function groupByRound(events: NarrativeEvent[]): Map<number, NarrativeEvent[]> {
	const map = new Map<number, NarrativeEvent[]>();
	for (const e of events) {
		const arr = map.get(e.round) || [];
		arr.push(e);
		map.set(e.round, arr);
	}
	return map;
}

export function NarrativeTimeline({
	events,
	agentMap,
	findings = [],
	findingIndexMap,
}: {
	events: NarrativeEvent[];
	agentMap: AgentMap;
	findings?: Finding[];
	findingIndexMap?: Map<string, number>;
}) {
	const { theme } = useTheme();
	if (events.length === 0) return null;
	const byRound = groupByRound(events);
	const rounds = [...byRound.keys()].sort((a, b) => a - b);

	return (
		<div className="relative space-y-1">
			<div className="absolute bottom-2 left-[4px] top-2 w-px bg-border/50" />

			{rounds.map((round) => {
				const roundEvents = byRound.get(round) ?? [];
				return (
					<div key={round} className="relative">
						<div className="relative flex items-center gap-2 py-1.5 pl-4">
							<div className="absolute left-0 h-[9px] w-[9px] rounded-full border border-border bg-surface-hover" />
							<span className="text-meta font-semibold tabular-nums text-text-tertiary">Round {round}</span>
						</div>

						<div className="pb-1.5 pl-4">
							{roundEvents.map((evt) => {
								const agentColor = getAgentColor(evt.agent, agentMap, theme);
								const hasRelated = evt.relatedAgents && evt.relatedAgents.length > 0;
								return (
									<div
										key={`${evt.agent}-${evt.round}-${evt.action}-${evt.detail.slice(0, 48)}`}
										className="relative flex items-start gap-2 py-1"
									>
										<div className="status-dot mt-[7px] shrink-0" style={{ color: agentColor }} />
										<div className="min-w-0 flex-1">
											<div className="flex flex-wrap items-baseline gap-1 text-[13.5px] font-medium leading-snug">
												<span className="text-agent-inline font-medium" style={{ color: agentColor }}>
													{getAgentLabel(evt.agent, agentMap)}
												</span>
												<span className="text-text-primary">
													{resolveFindingUuidMentions(evt.action, findings, findingIndexMap)}
												</span>
												{hasRelated && (
													<span className="inline-flex items-center gap-0.5">
														<span className="text-meta">→</span>
														{evt.relatedAgents?.map((ra) => (
															<span
																key={ra}
																className="text-agent-inline"
																style={{ color: getAgentColor(ra, agentMap, theme) }}
															>
																{getAgentLabel(ra, agentMap)}
															</span>
														))}
													</span>
												)}
											</div>
											<p className="mt-0.5 text-[13px] leading-[1.55] text-text-secondary">
												{resolveFindingUuidMentions(evt.detail, findings, findingIndexMap)}
											</p>
										</div>
									</div>
								);
							})}
						</div>
					</div>
				);
			})}
		</div>
	);
}
