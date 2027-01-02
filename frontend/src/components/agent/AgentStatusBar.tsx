import { memo, useMemo } from "react";
import { useTheme } from "../../hooks/useTheme";
import { buildAgentMap, getAgentColor, getAgentLabel, getAgentShortLabel } from "../../lib/agents";
import type { AgentId, AgentMeta, AgentStatus, Finding } from "../../lib/types";
import { EyeIcon, EyeOffIcon } from "../common/Icons";

interface Props {
	agents: AgentStatus[];
	findings: Finding[];
	agentMeta: AgentMeta[];
	hiddenAgents: Set<string>;
	onOpenAgent: (agentId: AgentId) => void;
	onToggleAgent: (agentId: AgentId) => void;
}

function isActiveAgentStatus(status: string): boolean {
	return status === "thinking" || status === "tool_use" || status === "writing" || status === "reacting";
}

function StatusDot({ status, color, pulse }: { status: string; color: string; pulse: boolean }) {
	if (isActiveAgentStatus(status)) {
		return (
			<span
				aria-hidden="true"
				className={`inline-block h-2 w-2 shrink-0 rounded-full ${pulse ? "status-dot-pulse" : ""}`}
				style={{ color, backgroundColor: color }}
			/>
		);
	}
	if (status === "round_ready") {
		return <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full bg-success" />;
	}
	if (status === "dead") {
		return <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full bg-error" />;
	}
	return (
		<span
			aria-hidden="true"
			className="inline-block h-2 w-2 shrink-0 rounded-full"
			style={{ backgroundColor: color }}
		/>
	);
}

export const AgentStatusBar = memo(function AgentStatusBar({
	agents,
	findings,
	agentMeta,
	hiddenAgents,
	onOpenAgent,
	onToggleAgent,
}: Props) {
	const { theme } = useTheme();
	const agentMap = useMemo(() => buildAgentMap(agentMeta), [agentMeta]);
	const agentById = useMemo(() => new Map(agents.map((a) => [a.agent_id, a])), [agents]);

	const agentIds = useMemo(() => {
		const metaIds = agentMeta.map((m) => m.id);
		const extraIds = agents.map((a) => a.agent_id).filter((id) => !metaIds.includes(id));
		return [...metaIds, ...new Set(extraIds)];
	}, [agents, agentMeta]);

	const findingCounts = useMemo(() => {
		const counts: Record<string, number> = {};
		for (const id of agentIds) counts[id] = 0;
		for (const f of findings) counts[f.agent_id] = (counts[f.agent_id] ?? 0) + 1;
		return counts;
	}, [findings, agentIds]);

	if (agentIds.length === 0) return null;

	return (
		<div className="relative border-b border-border/60">
			<div className="scrollbar-none flex flex-nowrap items-center gap-1.5 overflow-x-auto px-2 py-1.5 pr-8 lg:flex-wrap lg:gap-1 lg:overflow-visible lg:pr-2">
				{agentIds.map((id) => {
					const agent = agentById.get(id);
					const status = agent?.status ?? "idle";
					const color = getAgentColor(id, agentMap, theme);
					const fullLabel = getAgentLabel(id, agentMap);
					const shortLabel = getAgentShortLabel(id, agentMap);
					const isDead = status === "dead";
					const isHidden = hiddenAgents.has(id);
					const isLiveActive = !isDead && !isHidden && isActiveAgentStatus(status);
					const count = findingCounts[id] ?? 0;
					const round = agent?.current_round ?? 0;
					const detailsParts: string[] = [];
					if (round > 0) detailsParts.push(`Round ${round}`);
					detailsParts.push(`${count} ${count === 1 ? "finding" : "findings"}`);
					if (isDead) detailsParts.push("offline");
					if (isHidden) detailsParts.push("hidden");
					const labelName = fullLabel.toLowerCase().includes(shortLabel.replace(/…$/, "").toLowerCase())
						? fullLabel
						: shortLabel;
					const inspectAriaLabel = `Inspect ${labelName} agent: ${detailsParts.join(", ")}`;

					return (
						<div
							key={id}
							className={`inline-flex shrink-0 items-center gap-0.5 rounded-md border pl-1.5 pr-0.5 py-0.5 lg:pl-1 motion-safe:transition-[background-color,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border-light hover:bg-surface/85 ${
								isHidden
									? "border-dashed border-control-border/70 bg-surface/40"
									: isLiveActive
										? "border-border-light bg-surface/85 shadow-[var(--panel-rim)]"
										: "border-border bg-surface/65"
							}`}
						>
							<button
								type="button"
								aria-label={inspectAriaLabel}
								className="flex min-h-[28px] pointer-coarse:min-h-10 cursor-pointer items-center gap-1.5 lg:gap-1 border-none bg-transparent px-1 py-0.5 transition-colors"
								onClick={() => onOpenAgent(id)}
								onContextMenu={(e) => {
									e.preventDefault();
									onToggleAgent(id);
								}}
								title={`Inspect ${fullLabel} findings · Right-click to toggle visibility`}
							>
								<StatusDot
									status={status}
									color={isDead || isHidden ? "var(--color-text-quaternary)" : color}
									pulse={isLiveActive}
								/>
								<span
									className={`whitespace-nowrap text-[11px] font-medium ${
										isHidden ? "line-through text-text-quaternary" : isDead ? "text-text-quaternary" : ""
									}`}
									style={isDead || isHidden ? undefined : { color }}
								>
									{shortLabel}
								</span>
								<span
									aria-hidden="true"
									className="inline-flex items-center gap-0.5 text-[10px] tabular-nums text-text-quaternary"
								>
									{round > 0 && (
										<>
											<span>R{round}</span>
											<span>·</span>
										</>
									)}
									<span>{count}f</span>
								</span>
							</button>
							<button
								type="button"
								aria-pressed={!isHidden}
								aria-label={`${fullLabel} visible on graph`}
								title={isHidden ? `Show ${fullLabel} on graph` : `Hide ${fullLabel} from graph`}
								onClick={() => onToggleAgent(id)}
								className={`flex min-h-[28px] min-w-[28px] pointer-coarse:min-h-10 pointer-coarse:min-w-10 shrink-0 cursor-pointer items-center justify-center rounded transition-colors hover:bg-surface-hover hover:text-text-primary ${
									isHidden ? "text-text-secondary" : "text-text-tertiary"
								}`}
							>
								{isHidden ? (
									<EyeOffIcon className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
								) : (
									<EyeIcon className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
								)}
							</button>
						</div>
					);
				})}
			</div>
			<div
				aria-hidden="true"
				className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-bg via-bg/70 to-transparent lg:hidden"
			/>
		</div>
	);
});
