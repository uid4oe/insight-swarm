import { memo, useMemo } from "react";
import { useTheme } from "../../hooks/useTheme";
import type { AgentMap } from "../../lib/agents";
import { getAgentColor, getAgentLabel, getAgentShortLabel } from "../../lib/agents";
import { timeAgo, truncateExcerpt } from "../../lib/format";
import type { ActivityEntry } from "../../lib/types";
import { cleanSummary, formatReplayOffset, getActionMeta } from "./activity-utils";

interface Props {
	entry: ActivityEntry;
	agentMap: AgentMap;
	isLatest: boolean;
	replayStartedAt?: string | null;
	nowMs?: number;
}

export const ActivityRow = memo(function ActivityRow({ entry, agentMap, isLatest, replayStartedAt, nowMs }: Props) {
	const { theme } = useTheme();
	const meta = getActionMeta(entry.action);
	const color = getAgentColor(entry.agent_id, agentMap, theme);
	const fullLabel = getAgentLabel(entry.agent_id, agentMap);
	const shortLabel = getAgentShortLabel(entry.agent_id, agentMap);
	const { fullSummary, summary } = useMemo(() => {
		const isNonContradictConnection = entry.action === "create_connection" && !/\bcontradicts\b/i.test(entry.summary);
		const rawSummary = isNonContradictConnection ? entry.summary.replace(/^⚡\s*/, "") : entry.summary;
		const full = cleanSummary(rawSummary, { truncate: false });
		return { fullSummary: full, summary: truncateExcerpt(full, 120) };
	}, [entry.action, entry.summary]);
	const timestamp = replayStartedAt
		? formatReplayOffset(entry.created_at, replayStartedAt)
		: timeAgo(entry.created_at, nowMs);

	if (meta.category === "lifecycle") {
		return (
			<div
				className={`flex items-center gap-1.5 border-l-2 px-3 py-1 ${
					isLatest ? "animate-fade-in border-l-accent/70 bg-accent/[0.06]" : "border-l-transparent"
				}`}
			>
				<span
					aria-hidden="true"
					className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
					style={{ backgroundColor: color }}
				/>
				<span className="whitespace-nowrap text-[10px] font-medium" style={{ color }} title={fullLabel}>
					{shortLabel}
				</span>
				<span className={`text-[10px] ${meta.accent}`}>{meta.verb.toLowerCase()}</span>
				<span className="flex-1" />
				<span className="font-mono text-[10px] tabular-nums text-text-quaternary">{timestamp}</span>
			</div>
		);
	}

	const hasSummary = Boolean(summary) && (meta.category !== "collaboration" || entry.action === "post_question");

	return (
		<div
			className={`group flex items-start gap-2 border-b border-border/70 border-l-2 px-3 py-2 motion-safe:transition-[background-color,border-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-chip-subtle ${
				isLatest
					? "animate-fade-in border-l-accent/70 bg-accent/[0.06]"
					: "border-l-transparent hover:border-l-border-light"
			}`}
		>
			<span
				aria-hidden="true"
				className="mt-[5px] inline-block h-1.5 w-1.5 shrink-0 rounded-full"
				style={{ backgroundColor: color }}
			/>

			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-1.5">
					<span aria-hidden="true" className={`text-[10px] leading-none ${meta.accent}`}>
						{meta.icon}
					</span>
					<span className={`text-[10px] font-semibold ${meta.accent}`}>{meta.verb}</span>
					<span aria-hidden="true" className="text-[10px] text-text-quaternary">
						·
					</span>
					<span className="whitespace-nowrap text-[10px] font-medium" style={{ color }} title={fullLabel}>
						{shortLabel}
					</span>
					<span className="flex-1" />
					<span className="font-mono text-[10px] tabular-nums text-text-quaternary">{timestamp}</span>
				</div>
				{hasSummary && (
					<p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-text-tertiary" title={fullSummary}>
						{summary}
					</p>
				)}
			</div>
		</div>
	);
});
