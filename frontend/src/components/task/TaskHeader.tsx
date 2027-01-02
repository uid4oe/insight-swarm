import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { IS_DEMO_MODE } from "../../lib/config";
import { cancelTask } from "../../lib/data-source";
import { hasOpenModalOrMenu, isComposingEvent, prefersReducedMotion } from "../../lib/dom";
import { formatDuration } from "../../lib/format";
import { showToast } from "../../lib/toast";
import type { AgentStatus, TaskStatus } from "../../lib/types";
import { ElapsedTimer } from "../common/ElapsedTimer";
import { CheckIcon, MenuIcon, PlayIcon } from "../common/Icons";
import { ThemeToggle } from "../common/ThemeToggle";
import { prefetchReplayAssets } from "./TaskViewShared";

const STATUS_PILL_STYLES: Record<TaskStatus, string> = {
	queued: "border-warning/25 bg-warning/10 text-warning",
	running: "border-accent-strong/30 bg-accent-strong/10 text-accent",
	completed: "border-success/25 bg-success/10 text-success",
	failed: "border-error/25 bg-error/10 text-error",
	cancelled: "border-border-light bg-surface text-text-tertiary",
};

interface Props {
	title: string;
	prompt?: string;
	currentRound?: number;
	totalRounds?: number;
	status: TaskStatus;
	startedAt: string | null;
	completedAt?: string | null;
	connected?: boolean;
	taskId: string;
	findingsCount?: number;
	connectionsCount?: number;
	thesesCount?: number;
	phase?: string | null;
	replayMode?: boolean;
	replayPlaying?: boolean;
	replayComplete?: boolean;
	canExport?: boolean;
	onToggleReplay?: () => void;
	onExportMarkdown?: () => void;
	onExportJson?: () => void;
	getShareUrl?: () => string;
	onOpenMobileMenu?: () => void;
	onOpenShortcuts?: () => void;
}

export function inferAgentPhase(agents: AgentStatus[]): string | null {
	if (agents.length === 0) return null;
	if (agents.some((a) => a.status === "reacting")) return "Reacting";
	if (agents.some((a) => a.status === "writing")) return "Writing";
	if (agents.some((a) => a.status === "thinking" || a.status === "tool_use")) return "Analyzing";
	if (agents.every((a) => a.status === "waiting" || a.status === "round_ready" || a.status === "dead"))
		return "Synchronizing";
	return null;
}

export const TaskHeader = memo(function TaskHeader({
	title,
	prompt,
	currentRound = 1,
	totalRounds,
	status,
	startedAt,
	completedAt = null,
	connected,
	taskId,
	findingsCount = 0,
	connectionsCount = 0,
	thesesCount = 0,
	phase = null,
	replayMode = false,
	replayPlaying = false,
	replayComplete = false,
	canExport: canExportProp,
	onToggleReplay,
	onExportMarkdown,
	onExportJson,
	getShareUrl,
	onOpenMobileMenu,
	onOpenShortcuts,
}: Props) {
	const maxRounds = Math.max(totalRounds ?? 4, currentRound);
	const progressPct = Math.min(100, Math.round((currentRound / maxRounds) * 100));

	const [confirmingCancel, setConfirmingCancel] = useState(false);
	const [cancelling, setCancelling] = useState(false);
	const [exportMenuOpen, setExportMenuOpen] = useState(false);
	const exportButtonId = useId();
	const exportMenuId = useId();
	const activeTaskIdRef = useRef<string | null>(taskId);
	const cancelConfirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const cancelButtonRef = useRef<HTMLButtonElement>(null);
	const confirmCancelButtonRef = useRef<HTMLButtonElement>(null);
	const cancelConfirmGroupRef = useRef<HTMLDivElement>(null);
	const restoreCancelFocusRef = useRef(false);
	const exportMenuRef = useRef<HTMLDivElement>(null);
	const exportDropdownRef = useRef<HTMLDivElement>(null);
	const exportButtonRef = useRef<HTMLButtonElement>(null);
	const { copied: shareCopied, triggerCopy: triggerShareCopy } = useCopyFeedback(taskId);
	const isCompleted = status === "completed";
	const showExport = !replayMode && (canExportProp ?? isCompleted) && Boolean(onExportMarkdown || onExportJson);

	useEffect(() => {
		if (!showExport) {
			setExportMenuOpen(false);
		}
	}, [showExport]);

	useEffect(() => {
		activeTaskIdRef.current = taskId;
		restoreCancelFocusRef.current = false;
		if (cancelConfirmTimerRef.current) {
			clearTimeout(cancelConfirmTimerRef.current);
			cancelConfirmTimerRef.current = null;
		}
		setConfirmingCancel(false);
		setCancelling(false);
		setExportMenuOpen(false);
	}, [taskId]);

	const dismissCancelConfirm = useCallback((restoreFocus: boolean) => {
		if (cancelConfirmTimerRef.current) {
			clearTimeout(cancelConfirmTimerRef.current);
			cancelConfirmTimerRef.current = null;
		}
		if (restoreFocus) {
			restoreCancelFocusRef.current = true;
		}
		setConfirmingCancel(false);
	}, []);

	useEffect(() => {
		if (confirmingCancel) {
			confirmCancelButtonRef.current?.focus();
			return;
		}
		if (restoreCancelFocusRef.current) {
			restoreCancelFocusRef.current = false;
			cancelButtonRef.current?.focus();
		}
	}, [confirmingCancel]);

	useEffect(() => {
		if (!confirmingCancel) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (isComposingEvent(e)) return;
			if (!cancelConfirmGroupRef.current || cancelConfirmGroupRef.current.closest("[inert]")) return;
			if (hasOpenModalOrMenu() || document.querySelector('[role="dialog"]') !== null) return;
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopImmediatePropagation();
				e.stopPropagation();
				if (!cancelling) {
					dismissCancelConfirm(true);
				}
			}
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [confirmingCancel, cancelling, dismissCancelConfirm]);

	useEffect(() => {
		return () => {
			activeTaskIdRef.current = null;
			if (cancelConfirmTimerRef.current) {
				clearTimeout(cancelConfirmTimerRef.current);
				cancelConfirmTimerRef.current = null;
			}
		};
	}, []);

	useEffect(() => {
		if (!exportMenuOpen || !showExport) return;
		const getMenuItems = () =>
			Array.from(exportDropdownRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
		getMenuItems()[0]?.focus();

		const onPointerDown = (e: PointerEvent) => {
			if (!exportMenuRef.current?.contains(e.target as Node)) {
				setExportMenuOpen(false);
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (isComposingEvent(e)) return;
			if (!exportMenuRef.current || exportMenuRef.current.closest("[inert]")) return;
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopImmediatePropagation();
				e.stopPropagation();
				setExportMenuOpen(false);
				exportButtonRef.current?.focus();
				return;
			}
			if (e.key === "Tab") {
				setExportMenuOpen(false);
				return;
			}
			const items = getMenuItems();
			if (items.length === 0) return;
			const currentIdx = items.indexOf(document.activeElement as HTMLElement);
			if (e.key === "ArrowDown") {
				e.preventDefault();
				items[(currentIdx + 1 + items.length) % items.length]?.focus();
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				items[(currentIdx - 1 + items.length) % items.length]?.focus();
			} else if (e.key === "Home") {
				e.preventDefault();
				items[0]?.focus();
			} else if (e.key === "End") {
				e.preventDefault();
				items[items.length - 1]?.focus();
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [exportMenuOpen, showExport]);

	const armCancel = () => {
		setConfirmingCancel(true);
		if (cancelConfirmTimerRef.current) clearTimeout(cancelConfirmTimerRef.current);
		cancelConfirmTimerRef.current = setTimeout(() => {
			cancelConfirmTimerRef.current = null;
			if (cancelConfirmGroupRef.current?.contains(document.activeElement)) {
				restoreCancelFocusRef.current = true;
			}
			setConfirmingCancel(false);
		}, 5000);
	};

	const executeCancel = async () => {
		if (IS_DEMO_MODE) return;
		if (cancelConfirmTimerRef.current) {
			clearTimeout(cancelConfirmTimerRef.current);
			cancelConfirmTimerRef.current = null;
		}
		const targetTaskId = taskId;
		setCancelling(true);
		try {
			await cancelTask(targetTaskId);
		} catch (e) {
			const message = e instanceof Error && e.message.trim() ? e.message : "Failed to cancel analysis";
			showToast(message, "error");
			const focusWasLostOrInside =
				document.activeElement === document.body || cancelConfirmGroupRef.current?.contains(document.activeElement);
			if (activeTaskIdRef.current === targetTaskId && focusWasLostOrInside) {
				restoreCancelFocusRef.current = true;
			}
		} finally {
			if (activeTaskIdRef.current === targetTaskId) {
				setCancelling(false);
				setConfirmingCancel(false);
			}
		}
	};

	const immediatePhase = replayMode || prefersReducedMotion();
	const [displayPhase, setDisplayPhase] = useState<string | null>(phase);
	const [phaseTransition, setPhaseTransition] = useState(false);
	const phaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		if (phaseTimerRef.current) {
			clearTimeout(phaseTimerRef.current);
			phaseTimerRef.current = null;
		}
		if (immediatePhase) {
			setPhaseTransition(false);
			setDisplayPhase(phase);
			return;
		}
		if (phase === displayPhase) {
			setPhaseTransition(false);
			return;
		}
		if (displayPhase === null || phase === null) {
			setPhaseTransition(false);
			setDisplayPhase(phase);
			return;
		}
		setPhaseTransition(true);
		phaseTimerRef.current = setTimeout(() => {
			phaseTimerRef.current = null;
			setDisplayPhase(phase);
			setPhaseTransition(false);
		}, 150);
		return () => {
			if (phaseTimerRef.current) {
				clearTimeout(phaseTimerRef.current);
				phaseTimerRef.current = null;
			}
		};
	}, [phase, displayPhase, immediatePhase]);

	const activePhase = immediatePhase ? phase : displayPhase;
	const isPhaseHidden = !immediatePhase && phaseTransition;

	const completedDuration = formatDuration(startedAt, completedAt);
	const isLiveRunning = !replayMode && (status === "running" || status === "queued");
	const replayStatusLabel = replayComplete ? "complete" : replayPlaying ? "replay" : "paused";
	const replayStatusStyle = replayComplete
		? "border-success/25 bg-success/10 text-success"
		: replayPlaying
			? "border-accent/30 bg-accent/10 text-accent"
			: "border-border-light bg-surface text-text-tertiary";
	const shouldPulseStatusDot = isLiveRunning || (replayMode && replayPlaying && !replayComplete);

	return (
		<header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-panel/85 px-3.5 py-2 shadow-[var(--panel-rim)] backdrop-blur-md sm:px-5 sm:py-2.5">
			<div className="flex min-w-0 flex-1 items-center gap-2.5">
				{onOpenMobileMenu && (
					<button
						type="button"
						onClick={onOpenMobileMenu}
						aria-label="Open navigation menu"
						className="flex h-8 w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-text-secondary transition-colors hover:border-border-light hover:text-text-primary lg:hidden"
					>
						<MenuIcon />
					</button>
				)}
				<div className="min-w-0 flex-1">
					<h1 className="truncate text-[14px] font-medium tracking-tight text-text-primary sm:text-[15px]">{title}</h1>
					{prompt && prompt.toLowerCase().trim() !== title.toLowerCase().trim() && status !== "completed" && (
						<p className="mt-0.5 max-w-2xl truncate text-meta" title={prompt}>
							{prompt}
						</p>
					)}
				</div>
			</div>

			<div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:gap-2.5">
				{(isLiveRunning || replayMode) && (
					<>
						{!replayMode && connected === false && status === "running" && (
							<span role="status" className="flex items-center gap-1.5 text-stat text-warning">
								<span className="status-dot-sm animate-pulse-slow" aria-hidden="true" />
								reconnecting
							</span>
						)}
						<div className="flex items-center gap-2">
							<div className="hidden h-[3px] w-20 overflow-hidden rounded-full bg-surface-hover sm:block">
								<div
									className="h-full rounded-full bg-text-tertiary transition-[width] duration-700"
									style={{ width: `${progressPct}%` }}
								/>
							</div>
							<span className="text-stat tabular-nums text-text-tertiary">
								R{currentRound}/{maxRounds}
								{activePhase && (
									<span
										className="ml-1 hidden font-normal normal-case tracking-normal text-text-quaternary transition-opacity duration-150 sm:inline"
										style={{ opacity: isPhaseHidden ? 0 : 1 }}
									>
										· {activePhase}
									</span>
								)}
							</span>
						</div>
						{findingsCount > 0 && (
							<span className="hidden items-center gap-2 text-meta tabular-nums sm:flex">
								<output
									aria-live="off"
									className="inline-flex items-center gap-1 text-action-finding"
									title={`${findingsCount} finding${findingsCount !== 1 ? "s" : ""}`}
									aria-label={`${findingsCount} finding${findingsCount !== 1 ? "s" : ""}`}
								>
									<span aria-hidden="true">◆</span>
									{findingsCount}
								</output>
								<output
									aria-live="off"
									className="inline-flex items-center gap-1 text-action-connection"
									title={`${connectionsCount} connection${connectionsCount !== 1 ? "s" : ""}`}
									aria-label={`${connectionsCount} connection${connectionsCount !== 1 ? "s" : ""}`}
								>
									<span aria-hidden="true">━</span>
									{connectionsCount}
								</output>
								{thesesCount > 0 && (
									<output
										aria-live="off"
										className="inline-flex items-center gap-1 text-action-thesis"
										title={`${thesesCount} ${thesesCount === 1 ? "thesis" : "theses"}`}
										aria-label={`${thesesCount} ${thesesCount === 1 ? "thesis" : "theses"}`}
									>
										<span aria-hidden="true">★</span>
										{thesesCount}
									</output>
								)}
							</span>
						)}
						{isLiveRunning && <ElapsedTimer startedAt={startedAt} className="text-stat tabular-nums" />}
						{isLiveRunning &&
							!IS_DEMO_MODE &&
							(confirmingCancel ? (
								<div
									ref={cancelConfirmGroupRef}
									data-cancel-confirm=""
									className="flex items-center gap-1.5 animate-fade-in"
								>
									<span role="status" className="text-[11px] text-error">
										Cancel?
									</span>
									<button
										ref={confirmCancelButtonRef}
										type="button"
										onClick={() => void executeCancel()}
										disabled={cancelling}
										className="btn-danger h-8 pointer-coarse:min-h-11 px-2.5 py-0 text-[11.5px]"
									>
										{cancelling ? "Stopping..." : "Confirm"}
									</button>
									<button
										type="button"
										onClick={() => dismissCancelConfirm(true)}
										disabled={cancelling}
										className="btn-ghost h-8 pointer-coarse:min-h-11 px-2.5 py-0 text-[11.5px]"
									>
										Keep
									</button>
								</div>
							) : (
								<button
									ref={cancelButtonRef}
									type="button"
									onClick={armCancel}
									className="btn-danger h-8 pointer-coarse:min-h-11 px-2.5 py-0 text-[11.5px]"
									title="Cancel analysis"
								>
									Cancel
								</button>
							))}
					</>
				)}

				{/* Completed duration */}
				{!replayMode && !isLiveRunning && completedDuration && (
					<span
						className="hidden font-mono text-[11px] tabular-nums text-text-quaternary lg:inline"
						title="Analysis runtime"
					>
						{completedDuration}
					</span>
				)}

				{/* Export dropdown menu (completed views) */}
				{showExport && (
					<div ref={exportMenuRef} className="relative">
						<button
							id={exportButtonId}
							ref={exportButtonRef}
							type="button"
							aria-haspopup="menu"
							aria-expanded={exportMenuOpen}
							aria-controls={exportMenuOpen ? exportMenuId : undefined}
							aria-label="Export analysis"
							onClick={() => setExportMenuOpen((v) => !v)}
							title="Export executive brief or JSON"
							className="inline-flex h-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border bg-surface/70 px-2.5 text-[11.5px] font-medium text-text-secondary transition-colors hover:border-border-light hover:bg-surface hover:text-text-primary"
						>
							<svg
								aria-hidden="true"
								width="12"
								height="12"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
								<polyline points="7 10 12 15 17 10" />
								<line x1="12" y1="15" x2="12" y2="3" />
							</svg>
							<span className="hidden sm:inline">Export</span>
						</button>
						{exportMenuOpen && (
							<div
								id={exportMenuId}
								ref={exportDropdownRef}
								role="menu"
								aria-labelledby={exportButtonId}
								className="hud-frosted absolute right-0 top-full z-40 mt-1.5 w-44 animate-fade-in rounded-lg border p-1"
							>
								{onExportMarkdown && (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setExportMenuOpen(false);
											exportButtonRef.current?.focus();
											onExportMarkdown();
										}}
										className="flex min-h-[32px] pointer-coarse:min-h-11 w-full cursor-pointer items-center justify-between rounded-md border-none bg-transparent px-2.5 py-1.5 text-left text-[12px] text-text-secondary transition-colors hover:bg-surface hover:text-text-primary focus-visible:bg-surface focus-visible:text-text-primary"
									>
										<span>Markdown Brief</span>
										<span className="font-mono text-[10.5px] text-text-quaternary">.md</span>
									</button>
								)}
								{onExportJson && (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setExportMenuOpen(false);
											exportButtonRef.current?.focus();
											onExportJson();
										}}
										className="flex min-h-[32px] pointer-coarse:min-h-11 w-full cursor-pointer items-center justify-between rounded-md border-none bg-transparent px-2.5 py-1.5 text-left text-[12px] text-text-secondary transition-colors hover:bg-surface hover:text-text-primary focus-visible:bg-surface focus-visible:text-text-primary"
									>
										<span>Full Analysis</span>
										<span className="font-mono text-[10.5px] text-text-quaternary">.json</span>
									</button>
								)}
							</div>
						)}
					</div>
				)}

				{/* Share Link button (completed + replay views) */}
				{getShareUrl && (status === "completed" || replayMode) && (
					<button
						type="button"
						onClick={() => {
							void triggerShareCopy(getShareUrl(), "Share link copied to clipboard", "Could not copy share link");
						}}
						title="Copy shareable link to current view"
						aria-label={shareCopied ? "Share link copied" : "Share link"}
						className={`inline-flex h-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors ${
							shareCopied
								? "border-success/40 bg-success/10 text-success"
								: "border-border bg-surface/70 text-text-secondary hover:border-accent/40 hover:bg-surface hover:text-text-primary"
						}`}
					>
						{shareCopied ? (
							<CheckIcon className="h-3 w-3" />
						) : (
							<svg
								aria-hidden="true"
								width="12"
								height="12"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
								<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
							</svg>
						)}
						<span className="hidden sm:inline">{shareCopied ? "Copied" : "Share"}</span>
					</button>
				)}

				{/* Demo Mode Replay CTA */}
				{IS_DEMO_MODE && onToggleReplay && (
					<button
						type="button"
						onClick={onToggleReplay}
						onPointerEnter={!replayMode ? () => prefetchReplayAssets(taskId) : undefined}
						onFocus={!replayMode ? () => prefetchReplayAssets(taskId) : undefined}
						className={
							replayMode
								? "btn-ghost h-8 pointer-coarse:min-h-11 px-2.5 py-0 text-[11.5px]"
								: "btn-primary h-8 pointer-coarse:min-h-11 px-2.5 py-0 text-[11.5px]"
						}
					>
						{replayMode ? (
							"Summary"
						) : (
							<>
								<PlayIcon size={10} />
								<span className="hidden sm:inline">Watch Replay</span>
								<span className="sm:hidden">Replay</span>
							</>
						)}
					</button>
				)}

				{/* Status badge */}
				<span
					className={`hidden h-6 items-center gap-1.5 rounded-full border px-2.5 text-[10.5px] font-medium uppercase tracking-wide ${
						status === "failed" || status === "cancelled" ? "sm:inline-flex" : "lg:inline-flex"
					} ${replayMode ? replayStatusStyle : STATUS_PILL_STYLES[status]}`}
				>
					<span className={`status-dot-sm ${shouldPulseStatusDot ? "status-dot-pulse" : ""}`} aria-hidden="true" />
					{replayMode ? replayStatusLabel : status}
				</span>

				<ThemeToggle />

				{onOpenShortcuts && (
					<button
						type="button"
						onClick={onOpenShortcuts}
						aria-label="Keyboard shortcuts"
						title="Keyboard shortcuts (?)"
						className="hidden h-8 w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md border border-border bg-surface/80 font-mono text-[11.5px] text-text-secondary transition-colors hover:border-border-light hover:bg-surface hover:text-text-primary sm:flex"
					>
						?
					</button>
				)}
			</div>
		</header>
	);
});
