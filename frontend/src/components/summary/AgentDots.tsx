import { useTheme } from "../../hooks/useTheme";
import type { AgentMap } from "../../lib/agents";
import { getAgentColor, getAgentLabel, getAgentShortLabel } from "../../lib/agents";
import type { AgentId } from "../../lib/types";

export function AgentDots({
	agents,
	agentMap,
	className = "",
}: {
	agents: AgentId[];
	agentMap: AgentMap;
	className?: string;
}) {
	const { theme } = useTheme();
	if (agents.length === 0) return null;
	const labelPrefix = agents.length === 1 ? "Agent" : "Agents";
	const ariaLabel = `${labelPrefix}: ${agents.map((a) => getAgentShortLabel(a, agentMap)).join(", ")}`;

	return (
		<div role="img" aria-label={ariaLabel} className={`flex shrink-0 items-center gap-1 ${className}`.trim()}>
			{agents.map((a) => (
				<span
					key={a}
					aria-hidden="true"
					className="status-dot"
					style={{ color: getAgentColor(a, agentMap, theme) }}
					title={getAgentLabel(a, agentMap)}
				/>
			))}
		</div>
	);
}
