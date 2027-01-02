import { useTheme } from "../../hooks/useTheme";
import type { AgentMap } from "../../lib/agents";
import { getAgentColor, getAgentLabel } from "../../lib/agents";
import type { AgentId } from "../../lib/types";

/** Lightweight inline agent name — colored text, no background, no uppercase. */
export function AgentMention({ agent, agentMap }: { agent: AgentId; agentMap?: AgentMap }) {
	const { theme } = useTheme();
	const color = getAgentColor(agent, agentMap, theme);
	return (
		<span className="text-agent-inline" style={{ color }}>
			{getAgentLabel(agent, agentMap)}
		</span>
	);
}
