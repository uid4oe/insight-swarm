import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AGENT_DEFINITIONS } from "../../../../shared/agent-definitions.js";
import { useTheme } from "../../hooks/useTheme";
import { adaptAgentColorForTheme, getAgentColor, getAgentLabel } from "../../lib/agents";
import { IS_DEMO_MODE } from "../../lib/config";
import type { DemoRunIndexEntry } from "../../lib/demo-source";
import { isComposingEvent } from "../../lib/dom";
import { formatDuration } from "../../lib/format";
import { PlayIcon } from "../common/Icons";
import { prefetchDemoAnalysis, prefetchReplayAssets } from "../task/TaskViewShared";

const EXAMPLE_PROMPTS = [
	"Stripe IPO at $65B",
	"OpenAI $300B — justified?",
	"Rivian long-term outlook",
	"Databricks vs Snowflake",
] as const;

const TEXTAREA_MIN_HEIGHT = 56;
const TEXTAREA_MAX_HEIGHT = 200;
const MIN_AGENTS = 2;
const MAX_PROMPT_LENGTH = 2000;

const DEFAULT_SELECTED = new Set(AGENT_DEFINITIONS.map((d) => d.id));

interface Props {
	creating: boolean;
	demoEntries?: DemoRunIndexEntry[];
	demoLoading?: boolean;
	demoError?: boolean;
	onSubmit: (prompt: string, selectedAgents?: string[]) => void;
	onSelectDemo?: (taskId: string, replay: boolean) => void;
	onRetryDemo?: () => void;
}

const SKELETON_CARD_IDS = ["sk-1", "sk-2", "sk-3"] as const;

function DemoGallery({
	entries,
	loading = false,
	error = false,
	onSelectDemo,
	onRetry,
}: {
	entries: DemoRunIndexEntry[];
	loading?: boolean;
	error?: boolean;
	onSelectDemo?: (taskId: string, replay: boolean) => void;
	onRetry?: () => void;
}) {
	const { theme } = useTheme();
	return (
		<div className="scrollbar-thin overscroll-contain flex flex-1 flex-col items-center overflow-y-auto px-5 py-10 sm:px-8 sm:py-14">
			<div className="my-auto w-full max-w-4xl space-y-8">
				{/* Header */}
				<div className="animate-stagger-up space-y-3 text-center" style={{ animationDelay: "0ms" }}>
					<div className="inline-flex items-center gap-2 rounded-full border border-accent/25 bg-accent/10 px-3 py-1 font-mono text-[11px] tabular-nums text-accent shadow-[var(--panel-rim)]">
						<span aria-hidden="true" className="status-dot status-dot-pulse" />
						Interactive Demo Showcase · Real {AGENT_DEFINITIONS.length}-Agent Runs
					</div>
					<h1 className="text-[30px] font-light leading-[1.15] tracking-[-0.02em] text-text-primary sm:text-[36px]">
						Insight Swarm
					</h1>
					<p className="mx-auto max-w-xl text-balance text-[14px] leading-relaxed text-text-tertiary">
						Explore real recorded multi-agent due diligence analyses with interactive knowledge graphs, cross-agent
						thesis synthesis, offline Graph RAG follow-up Q&amp;A, and step-by-step live event replay.
					</p>
				</div>

				{/* Recorded scenario cards */}
				{loading && entries.length === 0 ? (
					<div
						role="status"
						aria-label="Loading recorded demo analyses"
						className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
					>
						{SKELETON_CARD_IDS.map((id, idx) => (
							<div key={id} className="surface-card flex flex-col rounded-2xl p-4 lg:p-5">
								<div className="flex flex-1 flex-col gap-3">
									<div className="flex items-center justify-between gap-2">
										<div className="flex items-center gap-1.5">
											{["a", "b", "c", "d", "e"].map((dot) => (
												<span key={dot} className="inline-block h-2.5 w-2.5 rounded-full animate-shimmer" />
											))}
										</div>
										<span className="h-3 w-10 rounded animate-shimmer" />
									</div>
									<div className="flex flex-1 flex-col gap-2">
										<div className="h-5 w-4/5 rounded animate-shimmer" style={{ animationDelay: `${idx * 80}ms` }} />
										<div
											className="h-3.5 w-full rounded animate-shimmer"
											style={{ animationDelay: `${idx * 80 + 50}ms` }}
										/>
										<div
											className="h-3.5 w-2/3 rounded animate-shimmer"
											style={{ animationDelay: `${idx * 80 + 100}ms` }}
										/>
									</div>
								</div>
								<div className="mt-4 space-y-4">
									<div className="grid grid-cols-3 gap-1.5 rounded-lg border border-border/60 bg-surface/50 px-2.5 py-2.5">
										{["f", "c", "t"].map((col) => (
											<div key={col} className="flex flex-col items-center gap-1">
												<span className="h-3.5 w-7 rounded animate-shimmer" />
												<span className="h-2.5 w-10 rounded animate-shimmer" />
											</div>
										))}
									</div>
									<div className="flex flex-col gap-2">
										<div className="h-9 w-full rounded-lg animate-shimmer" />
										<div className="h-9 w-full rounded-lg animate-shimmer" />
									</div>
								</div>
							</div>
						))}
					</div>
				) : error && entries.length === 0 ? (
					<div
						role="alert"
						className="surface-card mx-auto flex max-w-md flex-col items-center gap-4 rounded-2xl px-6 py-8 text-center animate-fade-in"
					>
						<div className="icon-circle-error">
							<span className="text-lg text-error" aria-hidden="true">
								!
							</span>
						</div>
						<div className="space-y-1">
							<h2 className="text-[15px] font-semibold text-text-primary">Unable to load recorded demo data</h2>
							<p className="text-[13px] leading-relaxed text-text-tertiary">
								Check your connection and retry to browse recorded multi-agent analyses.
							</p>
						</div>
						{onRetry && (
							<button
								type="button"
								onClick={onRetry}
								className="btn-primary px-5 py-2 text-[12.5px] pointer-coarse:min-h-11"
							>
								Retry
							</button>
						)}
					</div>
				) : (
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
						{entries.map((entry, idx) => {
							const title = entry.title ?? entry.metadata.prompt;
							const duration = formatDuration(entry.startedAt ?? null, entry.completedAt ?? null);
							const stats = entry.stats;
							return (
								<div
									key={entry.id}
									className="surface-card card-interactive animate-stagger-up flex flex-col rounded-2xl p-4 lg:p-5"
									style={{ animationDelay: `${idx * 40}ms` }}
								>
									<div className="flex flex-1 flex-col gap-3">
										{/* Agent dots + duration */}
										<div className="flex items-center justify-between gap-2">
											{entry.metadata.selectedAgents.length > 0 ? (
												<div
													role="img"
													aria-label={`${entry.metadata.selectedAgents.length === 1 ? "Agent" : "Agents"}: ${entry.metadata.selectedAgents.map((agentId) => getAgentLabel(agentId)).join(", ")}`}
													className="flex items-center gap-1.5"
												>
													{entry.metadata.selectedAgents.map((agentId) => (
														<span
															key={agentId}
															aria-hidden="true"
															className="inline-block h-2.5 w-2.5 rounded-full"
															style={{ backgroundColor: getAgentColor(agentId, undefined, theme) }}
															title={getAgentLabel(agentId)}
														/>
													))}
												</div>
											) : (
												<div className="flex items-center gap-1.5" />
											)}
											{duration && (
												<span className="font-mono text-[10.5px] tabular-nums text-text-quaternary">{duration}</span>
											)}
										</div>

										{/* Title + headline */}
										<div className="flex flex-1 flex-col">
											<h2 className="text-balance text-[16px] font-semibold leading-snug text-text-primary sm:min-h-[2.75rem]">
												{title}
											</h2>
											{entry.headline && (
												<p className="mt-1.5 text-[12.5px] leading-relaxed text-text-tertiary">{entry.headline}</p>
											)}
										</div>
									</div>

									{/* Anchored stats + CTAs */}
									<div className="mt-4 space-y-4">
										{stats && (
											<div className="grid grid-cols-3 gap-1.5 rounded-lg border border-border/60 bg-surface/50 px-2.5 py-2 text-center">
												<div>
													<div className="font-mono text-[13px] font-semibold tabular-nums text-text-primary">
														{stats.findings}
													</div>
													<div className="text-[10px] text-text-quaternary">Findings</div>
												</div>
												<div>
													<div className="font-mono text-[13px] font-semibold tabular-nums text-text-primary">
														{stats.connections}
													</div>
													<div className="text-[10px] text-text-quaternary">Links</div>
												</div>
												<div>
													<div className="font-mono text-[13px] font-semibold tabular-nums text-thesis">
														{stats.theses}
													</div>
													<div className="text-[10px] text-text-quaternary">Theses</div>
												</div>
											</div>
										)}

										<div className="flex flex-col gap-2">
											<button
												type="button"
												onClick={() => onSelectDemo?.(entry.id, false)}
												onPointerEnter={() => prefetchDemoAnalysis(entry.id)}
												onFocus={() => prefetchDemoAnalysis(entry.id)}
												className="btn-primary w-full py-2 text-[12.5px] pointer-coarse:min-h-11"
											>
												Explore Summary
											</button>
											<button
												type="button"
												onClick={() => onSelectDemo?.(entry.id, true)}
												onPointerEnter={() => {
													prefetchDemoAnalysis(entry.id);
													prefetchReplayAssets(entry.id);
												}}
												onFocus={() => {
													prefetchDemoAnalysis(entry.id);
													prefetchReplayAssets(entry.id);
												}}
												className="btn-ghost w-full whitespace-nowrap px-3 py-2 text-[12.5px] pointer-coarse:min-h-11"
											>
												<PlayIcon size={12} className="shrink-0" />
												<span>Watch Replay</span>
												<span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-text-quaternary">
													{entry.metadata.eventCount}
												</span>
											</button>
										</div>
									</div>
								</div>
							);
						})}
					</div>
				)}

				{/* Specialist agent legend */}
				<div className="surface-card animate-stagger-up rounded-xl px-4 py-3" style={{ animationDelay: "140ms" }}>
					<div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11.5px]">
						<span className="tabular-nums text-text-quaternary">{AGENT_DEFINITIONS.length} Specialist Agents:</span>
						{AGENT_DEFINITIONS.map((agent) => {
							const agentColor = adaptAgentColorForTheme(agent.color, theme);
							return (
								<span
									key={agent.id}
									className="inline-flex items-center gap-1.5 font-medium"
									style={{ color: agentColor }}
								>
									<span
										aria-hidden="true"
										className="inline-block h-2 w-2 rounded-full"
										style={{ backgroundColor: agentColor }}
									/>
									{agent.shortLabel}
								</span>
							);
						})}
					</div>
				</div>
			</div>
		</div>
	);
}

export function HomePrompt({
	creating,
	demoEntries = [],
	demoLoading = false,
	demoError = false,
	onSubmit,
	onSelectDemo,
	onRetryDemo,
}: Props) {
	const { theme } = useTheme();
	const [value, setValue] = useState("");
	const [selectedAgents, setSelectedAgents] = useState<Set<string>>(new Set(DEFAULT_SELECTED));
	const [exiting, setExiting] = useState(false);
	const minAgentsHintId = useId();
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const submittingRef = useRef(false);

	const autoResize = useCallback(() => {
		const el = textareaRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(Math.max(el.scrollHeight, TEXTAREA_MIN_HEIGHT), TEXTAREA_MAX_HEIGHT)}px`;
	}, []);

	useEffect(() => {
		if (!IS_DEMO_MODE) {
			textareaRef.current?.focus();
		}
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: value triggers textarea height recalculation after render
	useEffect(() => {
		autoResize();
	}, [value, autoResize]);

	useEffect(() => {
		if (!creating) {
			submittingRef.current = false;
			if (exiting) {
				setExiting(false);
			}
		}
	}, [creating, exiting]);

	const toggleAgent = useCallback((agentId: string) => {
		setSelectedAgents((prev) => {
			const next = new Set(prev);
			if (next.has(agentId)) {
				if (next.size <= MIN_AGENTS) return prev;
				next.delete(agentId);
			} else {
				next.add(agentId);
			}
			return next;
		});
	}, []);

	if (IS_DEMO_MODE) {
		return (
			<DemoGallery
				entries={demoEntries}
				loading={demoLoading}
				error={demoError}
				onSelectDemo={onSelectDemo}
				onRetry={onRetryDemo}
			/>
		);
	}

	const trimmedLength = value.trim().length;
	const canSubmit =
		trimmedLength > 0 && trimmedLength <= MAX_PROMPT_LENGTH && !creating && selectedAgents.size >= MIN_AGENTS;

	const handleSubmit = () => {
		if (submittingRef.current || creating) return;
		const trimmed = value.trim();
		if (!trimmed || trimmed.length > MAX_PROMPT_LENGTH || selectedAgents.size < MIN_AGENTS) return;
		submittingRef.current = true;
		setExiting(true);
		onSubmit(trimmed, [...selectedAgents]);
	};

	return (
		<div
			className={`scrollbar-thin overscroll-contain flex flex-1 flex-col items-center overflow-y-auto px-6 py-12 transition-[transform,opacity] duration-300 ${exiting ? "translate-y-[-8px] scale-[0.97] opacity-0" : ""}`}
		>
			<div className="my-auto w-full max-w-2xl space-y-8">
				{/* Header */}
				<div className="animate-stagger-up space-y-3 text-center" style={{ animationDelay: "0ms" }}>
					<h1 className="text-[32px] font-light leading-[1.2] tracking-[-0.02em] text-text-primary">Insight Swarm</h1>
					<p className="text-balance text-[14px] text-text-tertiary">Multi-agent investment due diligence</p>
				</div>

				{/* Input */}
				<div className="animate-stagger-up mx-auto max-w-xl" style={{ animationDelay: "80ms" }}>
					<div className="chat-input-container group relative rounded-2xl border border-control-border bg-panel shadow-elevated motion-safe:transition-[border-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] focus-within:border-accent/75">
						<textarea
							ref={textareaRef}
							id="analysis-prompt"
							name="analysis-prompt"
							value={value}
							onChange={(e) => setValue(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.shiftKey && !isComposingEvent(e.nativeEvent)) {
									e.preventDefault();
									handleSubmit();
								}
							}}
							placeholder="What should we analyze?"
							disabled={creating}
							maxLength={MAX_PROMPT_LENGTH}
							rows={1}
							aria-label="Analysis prompt"
							className="block w-full resize-none bg-transparent py-4 pr-14 pl-5 text-base leading-relaxed text-text-primary placeholder:text-text-quaternary focus:outline-none lg:text-[15px] pointer-coarse:text-base pointer-coarse:pr-16"
							style={{ minHeight: TEXTAREA_MIN_HEIGHT, maxHeight: TEXTAREA_MAX_HEIGHT }}
						/>
						<button
							type="button"
							onClick={handleSubmit}
							disabled={!canSubmit}
							aria-label="Submit analysis"
							className="absolute right-3 bottom-3 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-white transition-[background-color,box-shadow,transform,opacity] duration-150 hover:bg-primary-hover active:scale-95 disabled:cursor-not-allowed disabled:opacity-25 pointer-coarse:h-11 pointer-coarse:w-11"
						>
							{creating ? (
								<span
									aria-hidden="true"
									className="spinner"
									style={{ width: 14, height: 14, borderColor: "rgba(255,255,255,0.3)", borderTopColor: "#fff" }}
								/>
							) : (
								<svg
									aria-hidden="true"
									width="16"
									height="16"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
									strokeLinecap="round"
									strokeLinejoin="round"
								>
									<path d="M5 12h14M12 5l7 7-7 7" />
								</svg>
							)}
						</button>
					</div>
				</div>

				{/* Examples */}
				<div
					className="animate-stagger-up mx-auto grid max-w-xl grid-cols-1 gap-2 sm:grid-cols-2"
					style={{ animationDelay: "160ms" }}
				>
					{EXAMPLE_PROMPTS.map((prompt) => (
						<button
							key={prompt}
							type="button"
							onClick={() => {
								setValue(prompt);
								textareaRef.current?.focus();
							}}
							className="min-h-[32px] cursor-pointer truncate rounded-full border border-border/70 bg-surface/50 px-3.5 py-2 text-[12px] leading-normal text-text-tertiary transition-colors hover:border-border-light hover:bg-surface hover:text-text-secondary pointer-coarse:min-h-11"
						>
							{prompt}
						</button>
					))}
				</div>

				{/* Agent Selection Cards */}
				<div className="animate-stagger-up" style={{ animationDelay: "240ms" }}>
					<div className="flex flex-wrap justify-center gap-3">
						{AGENT_DEFINITIONS.map((agent) => {
							const isSelected = selectedAgents.has(agent.id);
							const wouldGoBelow = isSelected && selectedAgents.size <= MIN_AGENTS;
							const agentColor = adaptAgentColorForTheme(agent.color, theme);
							return (
								<button
									key={agent.id}
									type="button"
									aria-pressed={isSelected}
									aria-disabled={wouldGoBelow}
									aria-describedby={minAgentsHintId}
									onClick={() => toggleAgent(agent.id)}
									disabled={creating}
									className={`group flex min-h-[44px] w-36 flex-col items-center justify-center gap-2 rounded-xl border px-3.5 py-3 text-center sm:w-40 pointer-coarse:min-h-11 ${
										wouldGoBelow
											? "cursor-not-allowed transition-colors duration-200"
											: "card-interactive cursor-pointer"
									} ${
										isSelected ? "surface-card border-border-light" : "border-border bg-transparent hover:bg-surface/40"
									} disabled:opacity-50`}
									title={wouldGoBelow ? `Cannot deselect — minimum ${MIN_AGENTS} agents required` : agent.description}
								>
									<div className="flex items-center gap-2">
										<span
											aria-hidden="true"
											className="inline-block h-2.5 w-2.5 rounded-full transition-opacity"
											style={{
												backgroundColor: agentColor,
												opacity: isSelected ? 1 : 0.4,
											}}
										/>
										<span
											className="text-[13px] font-medium transition-colors"
											style={{ color: isSelected ? agentColor : "var(--color-text-tertiary)" }}
										>
											{agent.shortLabel}
										</span>
									</div>

									<span className="line-clamp-2 text-[10px] leading-[1.4] text-text-quaternary">
										{agent.description.split(".")[0]}
									</span>
								</button>
							);
						})}
					</div>
					<p
						id={minAgentsHintId}
						aria-live="polite"
						className={
							selectedAgents.size <= MIN_AGENTS ? "mt-2.5 text-center text-[11.5px] text-text-tertiary" : "sr-only"
						}
					>
						Select at least {MIN_AGENTS} agents to run an analysis.
					</p>
				</div>
			</div>
		</div>
	);
}
