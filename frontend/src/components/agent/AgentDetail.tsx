import { useCallback, useEffect, useMemo, useState } from "react";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { useTheme } from "../../hooks/useTheme";
import { getAgentColor, getAgentDescription, getAgentLabel } from "../../lib/agents";
import { STATUS_LABELS } from "../../lib/constants";
import { buildFindingIndexMap, buildThesisIndexMap, resolveFindingUuidMentions } from "../../lib/emergence-analytics";
import { pct, roundName, timeAgo } from "../../lib/format";
import { buildRouteURL } from "../../lib/router";
import { useAppStore } from "../../lib/store";
import type {
	AgentId,
	AgentMeta,
	AgentStatus,
	Connection,
	Finding,
	InvestmentThesis,
	TaskStatus,
} from "../../lib/types";
import { ConfidenceMeter } from "../common/ConfidenceMeter";
import { Drawer } from "../common/Drawer";
import { CheckIcon, CopyIcon } from "../common/Icons";
import { DrawerBackButton } from "../detail/DrawerBackButton";

interface Props {
	taskId?: string;
	agentId: AgentId;
	agent: AgentStatus | null;
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	agentMeta: AgentMeta[];
	taskStatus?: TaskStatus;
	totalRounds?: number;
	onClose: () => void;
	onOpenFinding: (finding: Finding) => void;
	onOpenThesis?: (thesisId: string) => void;
	canGoBack?: boolean;
	backLabel?: string;
	onGoBack?: () => void;
}

function MiniStat({ label, value, color }: { label: string; value: number; color?: string }) {
	return (
		<div className="flex flex-col items-center">
			<span
				className="text-[18px] font-semibold tabular-nums leading-none"
				style={{ color: color ?? "var(--color-text-tertiary)" }}
			>
				{value}
			</span>
			<span className="mt-1 text-[9px] uppercase tracking-widest text-text-quaternary">{label}</span>
		</div>
	);
}

export function AgentDetail({
	taskId,
	agentId,
	agent,
	findings,
	connections,
	theses,
	agentMeta,
	taskStatus,
	totalRounds,
	onClose,
	onOpenFinding,
	onOpenThesis,
	canGoBack,
	backLabel,
	onGoBack,
}: Props) {
	const selectedTaskId = useAppStore((s) => s.selectedTaskId);
	const replayMode = useAppStore((s) => s.replayMode);
	const resolvedTaskId = taskId ?? selectedTaskId;
	const { copied, triggerCopy } = useCopyFeedback(`${resolvedTaskId ?? ""}:${agentId}`);

	const { theme } = useTheme();
	const color = getAgentColor(agentId, agentMeta, theme);
	const label = getAgentLabel(agentId, agentMeta);
	const description = getAgentDescription(agentId, agentMeta);
	const isTaskCompleted = taskStatus === "completed";
	const status = agent?.status ?? "idle";
	const isDead = !isTaskCompleted && status === "dead";
	const isActive =
		!isTaskCompleted &&
		(status === "thinking" || status === "tool_use" || status === "writing" || status === "reacting");

	const findingIndexMap = useMemo(() => buildFindingIndexMap(findings), [findings]);
	const thesisNumberMap = useMemo(() => buildThesisIndexMap(theses), [theses]);

	const agentFindings = useMemo(() => findings.filter((f) => f.agent_id === agentId), [findings, agentId]);
	const originalFindings = useMemo(() => agentFindings.filter((f) => !f.parent_finding_id), [agentFindings]);
	const reactions = useMemo(() => agentFindings.filter((f) => f.parent_finding_id), [agentFindings]);
	const agentConnections = useMemo(() => connections.filter((c) => c.created_by === agentId), [connections, agentId]);

	const agentTheses = useMemo(() => {
		const agentFindingIds = new Set(agentFindings.map((f) => f.id));
		return theses.filter(
			(t) =>
				t.created_by === agentId ||
				t.evidence.some((e) => agentFindingIds.has(e.finding_id)) ||
				t.votes.some((v) => v.agent_id === agentId),
		);
	}, [theses, agentFindings, agentId]);

	const [showAllFindings, setShowAllFindings] = useState(false);

	useEffect(() => {
		if (typeof agentId === "string") {
			setShowAllFindings(false);
		}
	}, [agentId]);

	const handleCopyLink = useCallback(() => {
		if (!resolvedTaskId) return;
		const path = buildRouteURL({ taskId: resolvedTaskId, agent: agentId });
		const url = typeof window !== "undefined" ? `${window.location.origin}${path}` : path;
		void triggerCopy(url, "Link copied to clipboard", "Could not copy link");
	}, [resolvedTaskId, agentId, triggerCopy]);

	const displayFindings = showAllFindings ? agentFindings : agentFindings.slice(0, 8);

	const headerStart = canGoBack && onGoBack ? <DrawerBackButton label={backLabel} onClick={onGoBack} /> : undefined;

	const completedRounds = totalRounds ?? (agent?.current_round || undefined);
	const liveRound = agent?.current_round
		? Math.min(agent.current_round, totalRounds ?? agent.current_round)
		: undefined;

	const hero = (
		<div className="relative px-6 pb-5 pt-2">
			<div className="flex items-center gap-4">
				<div aria-hidden="true" className="relative">
					<div
						className="flex h-12 w-12 items-center justify-center rounded-2xl"
						style={{ background: `color-mix(in srgb, ${color} 15%, transparent)` }}
					>
						<span className="text-[22px] font-bold uppercase" style={{ color }}>
							{label.charAt(0)}
						</span>
					</div>
					{isTaskCompleted && (
						<span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-drawer bg-success" />
					)}
					{isActive && (
						<span
							className="status-dot-pulse absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-drawer"
							style={{ color, background: color }}
						/>
					)}
					{isDead && (
						<span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-drawer bg-error" />
					)}
				</div>

				<div className="min-w-0 flex-1">
					<h2 className="text-[16px] font-semibold uppercase tracking-wide" style={{ color }}>
						{label}
					</h2>
					<div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
						{isTaskCompleted ? (
							<>
								<span className="font-medium text-success">Completed</span>
								{completedRounds !== undefined && (
									<span className="tabular-nums text-text-quaternary">
										{completedRounds} {completedRounds === 1 ? "round" : "rounds"}
									</span>
								)}
							</>
						) : (
							<>
								<span
									className={`font-medium ${isDead ? "text-error" : isActive ? "" : "text-text-tertiary"}`}
									style={isActive ? { color } : undefined}
								>
									{STATUS_LABELS[status]}
								</span>
								{!replayMode && agent?.last_heartbeat && (
									<span className="text-text-quaternary">{timeAgo(agent.last_heartbeat)}</span>
								)}
								{liveRound !== undefined && (
									<span className="tabular-nums text-text-quaternary">{roundName(liveRound)}</span>
								)}
							</>
						)}
					</div>
				</div>
			</div>

			<p className="mt-3 text-[13px] leading-[1.6] text-text-tertiary">{description}</p>

			{resolvedTaskId && (
				<div className="mt-3 flex flex-wrap items-center gap-1.5">
					<button
						type="button"
						onClick={handleCopyLink}
						className="inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface/70 px-2.5 py-1 text-[11.5px] font-medium text-text-secondary transition-colors hover:border-border-light hover:bg-surface hover:text-text-primary pointer-coarse:min-h-11"
					>
						{copied ? <CheckIcon className="h-3 w-3 text-success" /> : <CopyIcon className="h-3 w-3" />}
						<span>{copied ? "Copied" : "Copy Link"}</span>
					</button>
				</div>
			)}

			{agent?.current_task && !isDead && !isTaskCompleted && (
				<div
					className="mt-3 rounded-md border border-border border-l-[3px] px-3.5 py-2.5 text-[12.5px] text-text-secondary"
					style={{
						background: `color-mix(in srgb, ${color} 5%, transparent)`,
						borderLeftColor: color,
					}}
				>
					{agent.current_task}
				</div>
			)}

			<div className="mt-4 flex items-center justify-around rounded-lg border border-border bg-surface/70 py-3">
				<MiniStat label="Findings" value={originalFindings.length} color={color} />
				<div className="h-6 w-px bg-border" />
				<MiniStat label="Reactions" value={reactions.length} />
				<div className="h-6 w-px bg-border" />
				<MiniStat label="Links" value={agentConnections.length} />
				<div className="h-6 w-px bg-border" />
				<MiniStat label="Theses" value={agentTheses.length} />
			</div>
		</div>
	);

	return (
		<Drawer
			onClose={onClose}
			onEscape={canGoBack && onGoBack ? onGoBack : undefined}
			headerStart={headerStart}
			scrollKey={agentId}
			hero={hero}
			accent={color}
			label={`${label} agent details`}
		>
			<div className="flex flex-col gap-1">
				{agentTheses.length > 0 && (
					<div className="mb-3">
						<div className="mb-2 flex items-center gap-2">
							<h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">Theses</h3>
							<span className="text-[11px] font-mono tabular-nums text-text-quaternary">{agentTheses.length}</span>
							<span aria-hidden="true" className="flex-1 border-b border-border" />
						</div>
						<div className="flex flex-col gap-2">
							{agentTheses.map((thesis) => {
								const vote = thesis.votes.find((v) => v.agent_id === agentId);
								const isCreator = thesis.created_by === agentId;
								const thesisNum = thesisNumberMap.get(thesis.id);
								const cardContent = (
									<>
										<div className="mb-2 flex items-start gap-2">
											{thesisNum !== undefined && (
												<span className="mt-0.5 shrink-0 rounded bg-thesis/20 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-thesis">
													T{thesisNum}
												</span>
											)}
											<p className="min-w-0 flex-1 text-[13px] font-medium leading-snug text-text-secondary">
												{thesis.title}
											</p>
										</div>
										<ConfidenceMeter value={thesis.confidence} color="var(--color-thesis)" />
										<div className="mt-2 flex flex-wrap items-center gap-2">
											{isCreator && (
												<span
													className="rounded-md px-2 py-0.5 text-[10px] font-semibold"
													style={{
														background: `color-mix(in srgb, ${color} 10%, var(--color-panel))`,
														color,
													}}
												>
													Creator
												</span>
											)}
											{vote && (
												<span
													className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold ${vote.vote === "support" ? "pill-success" : "pill-error"}`}
												>
													<span aria-hidden="true">{vote.vote === "support" ? "\u25B2" : "\u25BC"}</span>
													<span>{vote.vote === "support" ? "Supports" : "Challenges"}</span>
												</span>
											)}
											{!isCreator && !vote && (
												<span className="pill-info rounded-md px-2 py-0.5 text-[10px] font-semibold">Evidence</span>
											)}
										</div>
										{vote?.reasoning && (
											<p className="mt-2 text-[12px] leading-relaxed text-text-quaternary italic">
												&ldquo;{resolveFindingUuidMentions(vote.reasoning, findings, findingIndexMap)}&rdquo;
											</p>
										)}
									</>
								);

								return onOpenThesis ? (
									<button
										type="button"
										key={thesis.id}
										onClick={() => onOpenThesis(thesis.id)}
										className="card-interactive w-full cursor-pointer rounded-lg border border-border bg-chip-subtle px-4 py-3 text-left hover:bg-chip"
									>
										{cardContent}
									</button>
								) : (
									<div key={thesis.id} className="rounded-lg border border-border bg-chip-subtle px-4 py-3">
										{cardContent}
									</div>
								);
							})}
						</div>
					</div>
				)}

				{agentFindings.length > 0 && (
					<div>
						<div className="mb-2 flex items-center gap-2">
							<h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">Findings</h3>
							<span className="text-[11px] font-mono tabular-nums text-text-quaternary">{agentFindings.length}</span>
							<span aria-hidden="true" className="flex-1 border-b border-border" />
						</div>
						<div className="flex flex-col gap-1.5">
							{displayFindings.map((f) => {
								const findingNum = findingIndexMap.get(f.id);
								return (
									<button
										type="button"
										key={f.id}
										className="card-interactive w-full cursor-pointer rounded-lg border border-border border-l-[3px] bg-chip-subtle px-4 py-2.5 text-left hover:bg-chip"
										style={{
											borderLeftColor: f.parent_finding_id ? "var(--color-border-light)" : color,
										}}
										onClick={() => onOpenFinding(f)}
									>
										<div className="mb-0.5 flex items-center justify-between">
											<div className="flex items-center gap-1.5">
												{f.parent_finding_id && (
													<span aria-hidden="true" className="text-[10px] text-text-quaternary">
														{"\u21BB"}
													</span>
												)}
												{findingNum !== undefined && (
													<span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-text-secondary">
														#{findingNum}
													</span>
												)}
												<span className="rounded bg-chip px-1.5 py-0.5 text-[10px] tabular-nums text-text-quaternary">
													{roundName(f.round)}
												</span>
											</div>
											<span className="font-mono text-[11px] tabular-nums text-text-quaternary">
												{pct(f.confidence)}%
											</span>
										</div>
										<p className="text-[13px] leading-snug text-text-secondary">{f.title}</p>
									</button>
								);
							})}
						</div>
						{agentFindings.length > 8 && (
							<button
								type="button"
								aria-expanded={showAllFindings}
								className="mt-2 inline-flex min-h-[30px] cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-text-tertiary transition-colors hover:bg-surface/50 hover:text-text-primary pointer-coarse:min-h-11"
								onClick={() => setShowAllFindings((v) => !v)}
							>
								<span>{showAllFindings ? "Show fewer" : `Show all (${agentFindings.length})`}</span>
								<span aria-hidden="true" className="text-[9px]">
									{showAllFindings ? "\u25B2" : "\u25BC"}
								</span>
							</button>
						)}
					</div>
				)}

				{agentFindings.length === 0 && agentTheses.length === 0 && (
					<div className="py-16 text-center">
						<div
							aria-hidden="true"
							className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl"
							style={{ background: `color-mix(in srgb, ${color} 8%, transparent)` }}
						>
							<span className="text-2xl" style={{ color: `color-mix(in srgb, ${color} 70%, transparent)` }}>
								{isDead ? "\u2717" : "\u25CB"}
							</span>
						</div>
						<p className="text-[13px] text-text-quaternary">
							{isDead
								? "This agent went offline before producing any output."
								: "This agent hasn't produced any findings yet."}
						</p>
					</div>
				)}
			</div>
		</Drawer>
	);
}
