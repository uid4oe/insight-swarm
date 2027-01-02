import { useTheme } from "../../hooks/useTheme";
import { adaptAgentColorForTheme } from "../../lib/agents";
import type { AgentMeta, AgentStatus, RoundState } from "../../lib/types";
import { ElapsedTimer } from "../common/ElapsedTimer";

interface Props {
	prompt: string;
	status: "queued" | "running" | "completed" | "failed" | "cancelled";
	agentMeta: AgentMeta[];
	agents: AgentStatus[];
	roundState: RoundState | null;
	totalRounds?: number;
	startedAt: string | null;
}

export function TaskLaunchView({ prompt, status, agentMeta, agents, roundState, totalRounds, startedAt }: Props) {
	const { theme } = useTheme();
	const isQueued = status === "queued";
	const hasAgents = agentMeta.length > 0 || agents.length > 0;
	const currentRound = roundState?.round_number ?? 1;
	const maxRounds = Math.max(totalRounds ?? 4, currentRound);

	return (
		<div className="flex min-h-0 flex-1 flex-col items-center justify-center animate-fade-in">
			<div className="flex w-full max-w-lg flex-col items-center gap-8 px-6">
				{/* Prompt */}
				<p className="text-center text-[20px] font-light tracking-[-0.01em] leading-relaxed text-text-primary">
					{prompt}
				</p>

				{/* Agent dots — minimal colored circles, no labels */}
				{hasAgents ? (
					<div className="flex items-center justify-center gap-3">
						{agentMeta.map((m) => {
							const agent = agents.find((a) => a.agent_id === m.id);
							const isActive =
								agent?.status === "thinking" ||
								agent?.status === "tool_use" ||
								agent?.status === "writing" ||
								agent?.status === "reacting";
							const agentColor = adaptAgentColorForTheme(m.color, theme);
							return (
								<span
									key={m.id}
									className={`inline-block h-2.5 w-2.5 rounded-full transition-opacity duration-300 ${isActive ? "status-dot-pulse" : ""}`}
									style={{
										color: agentColor,
										backgroundColor: agentColor,
										opacity: agent?.status === "dead" ? 0.25 : agent ? 1 : 0.4,
									}}
									title={m.label}
								/>
							);
						})}
					</div>
				) : (
					<div aria-hidden="true" className="flex items-center gap-3">
						{[0, 1, 2].map((i) => (
							<span
								key={i}
								className="inline-block h-2.5 w-2.5 rounded-full bg-text-quaternary/30 animate-pulse"
								style={{ animationDelay: `${i * 200}ms` }}
							/>
						))}
					</div>
				)}

				{/* Status line */}
				<div role="status" className="flex flex-col items-center gap-1.5 text-[12px] text-text-tertiary">
					<span>{isQueued ? "Initializing…" : hasAgents ? "Preparing agents…" : "Setting up…"}</span>
					{!isQueued && (
						<span className="font-mono text-[11px] tabular-nums text-text-quaternary">
							Round {currentRound}/{maxRounds}
							{startedAt && (
								<>
									{" · "}
									<ElapsedTimer startedAt={startedAt} />
								</>
							)}
						</span>
					)}
				</div>
			</div>
		</div>
	);
}
