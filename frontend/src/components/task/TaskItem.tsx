import { memo } from "react";
import { useTheme } from "../../hooks/useTheme";
import { getAgentColor } from "../../lib/agents";
import { IS_DEMO_MODE } from "../../lib/config";
import type { DemoRunIndexEntry } from "../../lib/demo-source";
import type { TaskSummary } from "../../lib/types";
import { prefetchDemoAnalysis } from "./TaskViewShared";

interface Props {
	task: TaskSummary;
	demoEntry?: DemoRunIndexEntry;
	isSelected: boolean;
	onSelect: (taskId: string) => void;
}

export const TaskItem = memo(function TaskItem({ task, demoEntry, isSelected, onSelect }: Props) {
	const { theme } = useTheme();
	const isActive = task.status === "running" || task.status === "queued";
	const agents = demoEntry?.metadata.selectedAgents ?? task.selectedAgents;
	const stats = demoEntry?.stats;

	const handlePrefetch = () => {
		if (!IS_DEMO_MODE || isSelected) return;
		prefetchDemoAnalysis(task.taskId);
	};

	return (
		<button
			type="button"
			aria-current={isSelected ? "page" : undefined}
			className={`mb-1 flex min-h-[38px] pointer-coarse:min-h-11 w-full cursor-pointer flex-col justify-center gap-1 rounded-lg border px-2.5 py-2 text-left font-sans motion-safe:transition-[background-color,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
				isSelected
					? "border-border-light bg-surface text-text-primary shadow-[var(--panel-rim-strong)]"
					: "border-transparent text-text-tertiary hover:border-border hover:bg-surface/65 hover:text-text-secondary"
			}`}
			onClick={() => onSelect(task.taskId)}
			onPointerEnter={handlePrefetch}
			onFocus={handlePrefetch}
		>
			<div className="flex w-full items-start gap-2">
				<span
					className={`line-clamp-2 min-w-0 flex-1 text-[13px] leading-snug ${isSelected ? "font-medium" : ""}`}
					title={task.title}
				>
					{task.title}
				</span>
				{isActive && (
					<>
						<span
							aria-hidden="true"
							className="status-dot-sm status-dot-pulse mt-1.5 shrink-0"
							style={{ color: task.status === "running" ? "var(--color-accent)" : "var(--color-warning)" }}
						/>
						<span className="sr-only">{task.status === "running" ? "Running" : "Queued"}</span>
					</>
				)}
				{!isActive && task.status === "failed" && (
					<>
						<span aria-hidden="true" className="mt-0.5 shrink-0 text-[10px] text-error">
							✗
						</span>
						<span className="sr-only">Failed</span>
					</>
				)}
				{!isActive && task.status === "cancelled" && (
					<>
						<span aria-hidden="true" className="mt-0.5 shrink-0 text-[10px] text-text-quaternary">
							■
						</span>
						<span className="sr-only">Cancelled</span>
					</>
				)}
			</div>

			{(agents.length > 0 || stats) && (
				<div className="flex items-center justify-between gap-2">
					<div aria-hidden="true" className="flex items-center gap-1">
						{agents.slice(0, 6).map((agentId) => (
							<span
								key={agentId}
								className="inline-block h-1.5 w-1.5 rounded-full opacity-80"
								style={{ backgroundColor: getAgentColor(agentId, undefined, theme) }}
							/>
						))}
					</div>
					{stats && (
						<span
							className="shrink-0 whitespace-nowrap font-mono text-[10px] tabular-nums text-text-quaternary"
							title={`${stats.findings} ${stats.findings === 1 ? "finding" : "findings"}, ${stats.theses} ${stats.theses === 1 ? "thesis" : "theses"}`}
						>
							{stats.findings} {stats.findings === 1 ? "finding" : "findings"} · {stats.theses}{" "}
							{stats.theses === 1 ? "thesis" : "theses"}
						</span>
					)}
				</div>
			)}
		</button>
	);
});
