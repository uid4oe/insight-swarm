import {
	memo,
	type PointerEvent,
	type KeyboardEvent as ReactKeyboardEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ReplayController, ReplayMarker, ReplaySpeed } from "../../hooks/useReplayController";
import { useRovingTabIndex } from "../../hooks/useRovingTabIndex";
import { isComposingEvent } from "../../lib/dom";
import { formatClockMs } from "../../lib/format";
import { VALID_REPLAY_SPEEDS } from "../../lib/router";
import { PlayIcon } from "../common/Icons";

interface Props {
	replay: ReplayController;
	onExitReplay: () => void;
}

interface HoverPreview {
	pct: number;
	index: number;
	round: number;
	virtualMs: number;
	milestoneKind: ReplayMarker["kind"] | null;
}

const SCRUB_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

const MARKER_PRIORITY: Record<ReplayMarker["kind"], number> = {
	thesis: 4,
	contradiction: 3,
	round: 2,
	finding: 1,
};

const MILESTONE_META: Record<ReplayMarker["kind"], { label: string; className: string }> = {
	thesis: { label: "Thesis", className: "text-thesis" },
	contradiction: { label: "Contradiction", className: "text-error" },
	round: { label: "Round", className: "text-text-secondary" },
	finding: { label: "Finding", className: "text-accent" },
};

const ScrubberMarkers = memo(function ScrubberMarkers({
	markers,
	maxIdx,
}: {
	markers: ReplayMarker[];
	maxIdx: number;
}) {
	if (maxIdx <= 0 || markers.length === 0) return null;

	return (
		<>
			{markers.map((marker) => {
				const leftPct = (marker.index / maxIdx) * 100;
				if (marker.kind === "round") {
					return (
						<span
							key={`r-${marker.index}`}
							className="pointer-events-none absolute -top-1 bottom-[-4px] z-0 w-px bg-text-tertiary/80"
							style={{ left: `${leftPct}%` }}
						/>
					);
				}
				if (marker.kind === "thesis") {
					return (
						<span
							key={`t-${marker.index}`}
							className="pointer-events-none absolute top-1/2 z-30 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-thesis shadow-sm"
							style={{ left: `${leftPct}%` }}
						/>
					);
				}
				if (marker.kind === "contradiction") {
					return (
						<span
							key={`c-${marker.index}`}
							className="pointer-events-none absolute top-1/2 z-20 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-error ring-1 ring-panel/80 shadow-sm"
							style={{ left: `${leftPct}%` }}
						/>
					);
				}
				return (
					<span
						key={`f-${marker.index}`}
						className="pointer-events-none absolute top-1/2 z-10 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent/80"
						style={{ left: `${leftPct}%` }}
					/>
				);
			})}
		</>
	);
});

export function ReplayControlsBar({ replay, onExitReplay }: Props) {
	const {
		playing,
		speed,
		currentIndex,
		totalEvents,
		isComplete,
		roundBoundaries,
		markers,
		elapsedVirtualMs,
		totalVirtualMs,
		getVirtualMsAt,
		state,
		play,
		pause,
		togglePlay,
		restart,
		setSpeed,
		seekTo,
		stepForward,
		stepBackward,
		jumpToRound,
	} = replay;

	const currentRound = state.roundState?.round_number ?? 1;
	const maxIdx = Math.max(1, totalEvents - 1);
	const progressPct = totalEvents > 1 ? (currentIndex / maxIdx) * 100 : 0;
	const [hoverPreview, setHoverPreview] = useState<HoverPreview | null>(null);
	const [announcement, setAnnouncement] = useState("");
	const pendingStepAnnounceRef = useRef(false);
	const prevCompleteRef = useRef(isComplete);

	const announce = useCallback((message: string) => {
		setAnnouncement((prev) => (prev === message ? `${message}\u00A0` : message));
	}, []);

	useEffect(() => {
		if (isComplete && !prevCompleteRef.current) {
			announce("Replay complete");
		}
		prevCompleteRef.current = isComplete;
	}, [isComplete, announce]);

	useEffect(() => {
		if (!pendingStepAnnounceRef.current) return;
		pendingStepAnnounceRef.current = false;
		if (totalEvents > 0) {
			announce(`Stepped to event ${currentIndex + 1} of ${totalEvents}, Round ${currentRound}`);
		}
	}, [currentIndex, totalEvents, currentRound, announce]);

	const handleTogglePlay = useCallback(() => {
		if (totalEvents === 0) return;
		const willPlay = !playing || isComplete;
		togglePlay();
		announce(willPlay ? "Replay playing" : "Replay paused");
	}, [totalEvents, playing, isComplete, togglePlay, announce]);

	const handleStepBackward = useCallback(() => {
		if (totalEvents === 0 || currentIndex === 0) return;
		pendingStepAnnounceRef.current = true;
		stepBackward();
	}, [totalEvents, currentIndex, stepBackward]);

	const handleStepForward = useCallback(() => {
		if (isComplete || totalEvents === 0) return;
		pendingStepAnnounceRef.current = true;
		stepForward();
	}, [isComplete, totalEvents, stepForward]);

	const handleRestart = useCallback(() => {
		if (totalEvents === 0) return;
		restart();
		announce("Replay restarted");
	}, [totalEvents, restart, announce]);

	const handleSelectSpeed = useCallback(
		(nextSpeed: ReplaySpeed) => {
			setSpeed(nextSpeed);
			announce(`Replay speed ${nextSpeed}x`);
		},
		[setSpeed, announce],
	);

	const handleJumpToRound = useCallback(
		(round: number) => {
			jumpToRound(round);
			announce(`Jumped to Round ${round}`);
		},
		[jumpToRound, announce],
	);

	const speedActiveIndex = Math.max(0, VALID_REPLAY_SPEEDS.indexOf(speed));
	const speedRoving = useRovingTabIndex({
		count: VALID_REPLAY_SPEEDS.length,
		activeIndex: speedActiveIndex,
		orientation: "horizontal",
		onSelect: (index) => {
			const next = VALID_REPLAY_SPEEDS[index];
			if (next !== undefined) handleSelectSpeed(next);
		},
	});

	const roundActiveIndex = Math.max(
		0,
		roundBoundaries.findIndex((b) => b.round === currentRound),
	);
	const roundRoving = useRovingTabIndex({
		count: roundBoundaries.length,
		activeIndex: roundActiveIndex,
		orientation: "horizontal",
		onSelect: (index) => {
			const target = roundBoundaries[index];
			if (target) handleJumpToRound(target.round);
		},
	});

	const draggingRef = useRef(false);
	const wasPlayingRef = useRef(false);
	const lastSeekIndexRef = useRef(currentIndex);
	lastSeekIndexRef.current = currentIndex;
	const scrubCleanupRef = useRef<(() => void) | null>(null);
	const scrubberRectRef = useRef<{ left: number; width: number } | null>(null);
	const lastHoverIndexRef = useRef<number | null>(null);

	useEffect(() => {
		const clearRect = () => {
			scrubberRectRef.current = null;
		};
		window.addEventListener("resize", clearRect);
		return () => window.removeEventListener("resize", clearRect);
	}, []);

	const finishScrub = useCallback(() => {
		if (!draggingRef.current) return;
		draggingRef.current = false;
		scrubCleanupRef.current?.();
		scrubCleanupRef.current = null;
		const shouldResume = wasPlayingRef.current;
		wasPlayingRef.current = false;
		if (shouldResume && lastSeekIndexRef.current < totalEvents - 1) {
			play();
		}
	}, [play, totalEvents]);

	useEffect(() => {
		return () => {
			scrubCleanupRef.current?.();
			scrubCleanupRef.current = null;
		};
	}, []);

	const handleScrubberPointerDown = (e: PointerEvent<HTMLInputElement>) => {
		if (totalEvents === 0) return;
		if (e.pointerType === "mouse" && e.button !== 0) return;
		draggingRef.current = true;
		wasPlayingRef.current = playing;
		if (playing) {
			pause();
		}
		scrubCleanupRef.current?.();
		const handleWindowEnd = () => finishScrub();
		window.addEventListener("pointerup", handleWindowEnd, { once: true });
		window.addEventListener("pointercancel", handleWindowEnd, { once: true });
		window.addEventListener("blur", handleWindowEnd, { once: true });
		scrubCleanupRef.current = () => {
			window.removeEventListener("pointerup", handleWindowEnd);
			window.removeEventListener("pointercancel", handleWindowEnd);
			window.removeEventListener("blur", handleWindowEnd);
		};
	};

	const handleScrubberKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
		if (totalEvents === 0 || isComposingEvent(e.nativeEvent)) return;
		if (SCRUB_KEYS.has(e.key) && playing) {
			pause();
		}
	};

	const findHoveredMilestoneKind = useCallback(
		(hoverIndex: number): ReplayMarker["kind"] | null => {
			if (markers.length === 0) return null;
			const tolerance = Math.max(1, Math.round(maxIdx * 0.015));
			let bestKind: ReplayMarker["kind"] | null = null;
			let bestPriority = 0;
			let bestDistance = Number.POSITIVE_INFINITY;

			for (const marker of markers) {
				const dist = Math.abs(marker.index - hoverIndex);
				if (dist > tolerance) continue;
				const priority = MARKER_PRIORITY[marker.kind];
				if (priority > bestPriority || (priority === bestPriority && dist < bestDistance)) {
					bestPriority = priority;
					bestDistance = dist;
					bestKind = marker.kind;
				}
			}
			return bestKind;
		},
		[markers, maxIdx],
	);

	const handleScrubberPointerEnter = (e: PointerEvent<HTMLDivElement>) => {
		if (e.pointerType === "touch") return;
		const rect = e.currentTarget.getBoundingClientRect();
		scrubberRectRef.current = rect.width > 0 ? { left: rect.left, width: rect.width } : null;
	};

	const handleScrubberPointerMove = (e: PointerEvent<HTMLDivElement>) => {
		if (e.pointerType === "touch" || totalEvents === 0) return;
		let rect = scrubberRectRef.current;
		if (!rect || rect.width <= 0) {
			const measured = e.currentTarget.getBoundingClientRect();
			if (measured.width <= 0) return;
			rect = { left: measured.left, width: measured.width };
			scrubberRectRef.current = rect;
		}
		const clampedRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
		const hoverIndex = totalEvents > 1 ? Math.round(clampedRatio * maxIdx) : 0;
		if (lastHoverIndexRef.current === hoverIndex) return;
		lastHoverIndexRef.current = hoverIndex;
		let hoverRound = roundBoundaries[0]?.round ?? 1;
		for (const b of roundBoundaries) {
			if (b.index <= hoverIndex) hoverRound = b.round;
			else break;
		}
		const pct = totalEvents > 1 ? (hoverIndex / maxIdx) * 100 : 0;
		setHoverPreview({
			pct,
			index: hoverIndex,
			round: hoverRound,
			virtualMs: getVirtualMsAt(hoverIndex),
			milestoneKind: findHoveredMilestoneKind(hoverIndex),
		});
	};

	const handleScrubberPointerLeave = () => {
		scrubberRectRef.current = null;
		lastHoverIndexRef.current = null;
		setHoverPreview(null);
	};

	const telemetry = useMemo(() => {
		const totalConnections = state.connections.length;
		if (totalConnections === 0) {
			return { crossAgentPct: 0, contradictions: 0 };
		}
		const agentByFinding = new Map<string, string>();
		for (const f of state.findings) {
			agentByFinding.set(f.id, f.agent_id);
		}
		let crossAgentCount = 0;
		let contradictions = 0;
		for (const c of state.connections) {
			const fromAgent = agentByFinding.get(c.from_finding_id);
			const toAgent = agentByFinding.get(c.to_finding_id);
			if (fromAgent && toAgent && fromAgent !== toAgent) crossAgentCount++;
			if (c.relationship === "contradicts") contradictions++;
		}
		return {
			crossAgentPct: Math.round((crossAgentCount / totalConnections) * 100),
			contradictions,
		};
	}, [state.findings, state.connections]);

	return (
		<div className="flex flex-col gap-1.5 border-b border-border/70 bg-panel/88 px-3 py-1.5 shadow-[var(--panel-rim)] backdrop-blur-md sm:px-4 sm:py-2">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 sm:gap-x-2.5">
				<div className="flex items-center gap-1.5">
					<button
						type="button"
						onClick={handleTogglePlay}
						disabled={totalEvents === 0}
						aria-label={playing ? "Pause replay" : "Play replay"}
						title={playing ? "Pause (Space)" : "Play (Space)"}
						className="flex h-8 w-8 min-h-[32px] min-w-[32px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md bg-primary text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.22)] motion-safe:transition-[background-color,box-shadow,scale] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-primary-hover motion-safe:active:scale-95 disabled:cursor-default disabled:opacity-35"
					>
						{playing ? (
							<svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
								<rect x="6" y="4" width="4" height="16" rx="1" />
								<rect x="14" y="4" width="4" height="16" rx="1" />
							</svg>
						) : (
							<PlayIcon size={11} />
						)}
					</button>
					<button
						type="button"
						onClick={handleStepBackward}
						disabled={totalEvents === 0 || currentIndex === 0}
						aria-label="Step backward to previous key event"
						title="Step backward to previous key event (Left Arrow)"
						className="flex h-8 w-8 min-h-[32px] min-w-[32px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-text-secondary shadow-[var(--panel-rim)] motion-safe:transition-[background-color,border-color,color,scale] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border-light hover:text-text-primary motion-safe:active:scale-95 disabled:cursor-default disabled:opacity-35"
					>
						<svg
							aria-hidden="true"
							width="12"
							height="12"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2.2"
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							<polyline points="15 18 9 12 15 6" />
						</svg>
					</button>
					<button
						type="button"
						onClick={handleStepForward}
						disabled={isComplete || totalEvents === 0}
						aria-label="Step forward to next key event"
						title="Step forward to next key event (Right Arrow)"
						className="flex h-8 w-8 min-h-[32px] min-w-[32px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-text-secondary shadow-[var(--panel-rim)] motion-safe:transition-[background-color,border-color,color,scale] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border-light hover:text-text-primary motion-safe:active:scale-95 disabled:cursor-default disabled:opacity-35"
					>
						<svg
							aria-hidden="true"
							width="12"
							height="12"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2.2"
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							<polyline points="9 18 15 12 9 6" />
						</svg>
					</button>
					<button
						type="button"
						onClick={handleRestart}
						disabled={totalEvents === 0}
						aria-label="Restart replay"
						title="Restart from Round 1"
						className="flex h-8 w-8 min-h-[32px] min-w-[32px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-text-tertiary shadow-[var(--panel-rim)] motion-safe:transition-[background-color,border-color,color,scale] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border-light hover:text-text-primary motion-safe:active:scale-95 disabled:cursor-default disabled:opacity-35"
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
							<polyline points="1 4 1 10 7 10" />
							<path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
						</svg>
					</button>
				</div>

				<div
					className="group relative flex min-h-[32px] pointer-coarse:min-h-11 min-w-[120px] flex-1 items-center rounded-md py-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent"
					onPointerEnter={handleScrubberPointerEnter}
					onPointerMove={handleScrubberPointerMove}
					onPointerLeave={handleScrubberPointerLeave}
					onPointerCancel={handleScrubberPointerLeave}
				>
					{hoverPreview && totalEvents > 0 && (
						<div
							aria-hidden="true"
							className="hud-frosted pointer-events-none absolute top-full z-30 mt-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono text-[10px] tabular-nums text-text-primary"
							style={{
								left: `${hoverPreview.pct}%`,
								transform: `translateX(-${hoverPreview.pct}%)`,
							}}
						>
							<span>
								R{hoverPreview.round} · {formatClockMs(hoverPreview.virtualMs)} · Event {hoverPreview.index + 1}/
								{totalEvents}
							</span>
							{hoverPreview.milestoneKind && (
								<span
									className={`ml-1.5 font-sans font-semibold ${MILESTONE_META[hoverPreview.milestoneKind].className}`}
								>
									· {MILESTONE_META[hoverPreview.milestoneKind].label}
								</span>
							)}
						</div>
					)}
					<div className="relative h-2 w-full rounded-full border border-control-border bg-surface-hover">
						<div
							className="pointer-events-none absolute inset-y-0 left-0 rounded-full bg-accent-strong"
							style={{ width: `${progressPct}%` }}
						/>
						{totalEvents > 1 && <ScrubberMarkers markers={markers} maxIdx={maxIdx} />}
						<span
							aria-hidden="true"
							className="pointer-events-none absolute top-1/2 z-40 h-3.5 w-3.5 pointer-coarse:h-5 pointer-coarse:w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-accent-strong shadow-sm transition-transform group-hover:scale-110"
							style={{ left: `${progressPct}%` }}
						/>
					</div>
					<input
						id="replay-timeline-scrubber"
						name="replay-timeline-scrubber"
						type="range"
						min={0}
						max={Math.max(0, totalEvents - 1)}
						value={currentIndex}
						disabled={totalEvents === 0}
						onKeyDown={handleScrubberKeyDown}
						onPointerDown={handleScrubberPointerDown}
						onPointerUp={finishScrub}
						onPointerCancel={finishScrub}
						onChange={(e) => {
							const nextIndex = Number(e.target.value);
							if (!draggingRef.current && playing) {
								pause();
							}
							lastSeekIndexRef.current = nextIndex;
							seekTo(nextIndex);
						}}
						aria-label="Replay timeline scrubber"
						aria-valuetext={
							totalEvents > 0
								? `Event ${currentIndex + 1} of ${totalEvents}, ${formatClockMs(elapsedVirtualMs)} of ${formatClockMs(totalVirtualMs)}, Round ${currentRound}`
								: "No replay events loaded"
						}
						className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
					/>
				</div>

				<div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-text-tertiary sm:gap-2">
					<span>
						{formatClockMs(elapsedVirtualMs)} / {formatClockMs(totalVirtualMs)}
					</span>
					<span aria-hidden="true" className="text-text-quaternary">
						·
					</span>
					<span className="text-text-quaternary">
						{totalEvents > 0 ? currentIndex + 1 : 0}/{totalEvents}
					</span>
				</div>

				{/* biome-ignore lint/a11y/useSemanticElements: toolbar button group avoids fieldset flex min-inline-size quirk */}
				<div
					role="group"
					aria-label="Replay speed"
					className="flex items-center rounded-md border border-border bg-surface/85 p-0.5 shadow-[var(--panel-rim)] backdrop-blur-md"
				>
					{VALID_REPLAY_SPEEDS.map((s, idx) => (
						<button
							key={s}
							type="button"
							aria-pressed={speed === s}
							{...speedRoving.getItemProps(idx)}
							onClick={() => handleSelectSpeed(s)}
							className={`min-h-[28px] min-w-[28px] pointer-coarse:min-h-10 pointer-coarse:min-w-10 cursor-pointer rounded px-1.5 font-mono text-[10.5px] tabular-nums transition-colors ${
								speed === s
									? "bg-accent-strong/14 font-semibold text-accent"
									: "text-text-tertiary hover:text-text-primary"
							}`}
						>
							{s}x
						</button>
					))}
				</div>
			</div>

			<div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2">
				<div className="relative min-w-0 max-w-full sm:w-auto">
					<div className="scrollbar-none flex flex-nowrap items-center gap-1 overflow-x-auto pr-6 sm:flex-wrap sm:overflow-visible sm:pr-0">
						{/* biome-ignore lint/a11y/useSemanticElements: toolbar button group avoids fieldset flex min-inline-size quirk */}
						<div
							role="group"
							aria-label="Jump to round"
							className="flex shrink-0 flex-nowrap items-center gap-1 sm:flex-wrap"
						>
							<span className="mr-1 hidden text-[10px] font-semibold uppercase tracking-wider text-text-quaternary sm:inline">
								Rounds
							</span>
							{roundBoundaries.map((b, idx) => {
								const isCurrent = currentRound === b.round;
								return (
									<button
										key={b.round}
										type="button"
										aria-pressed={isCurrent}
										{...roundRoving.getItemProps(idx)}
										onClick={() => handleJumpToRound(b.round)}
										className={`min-h-[28px] min-w-[28px] pointer-coarse:min-h-10 pointer-coarse:min-w-10 shrink-0 cursor-pointer rounded px-2 font-mono text-[10.5px] tabular-nums transition-colors ${
											isCurrent
												? "bg-accent-strong/14 font-semibold text-accent"
												: "bg-surface/60 text-text-tertiary hover:bg-surface-hover hover:text-text-primary"
										}`}
									>
										R{b.round}
									</button>
								);
							})}
						</div>
						<span className="ml-2 hidden items-center gap-2 text-[10px] text-text-quaternary lg:inline-flex">
							<span className="inline-flex items-center gap-1">
								<span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-accent/80" /> Finding
							</span>
							<span className="inline-flex items-center gap-1">
								<span aria-hidden="true" className="inline-block h-1.5 w-1.5 rotate-45 bg-thesis" /> Thesis
							</span>
							<span className="inline-flex items-center gap-1">
								<span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-error" /> Contradiction
							</span>
						</span>
					</div>
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-panel via-panel/80 to-transparent sm:hidden"
					/>
				</div>

				<div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
					<output
						aria-live="off"
						className="hud-frosted inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] tabular-nums sm:px-3"
						aria-label="Live emergence telemetry"
					>
						<span className="text-text-tertiary">
							Cross-agent{" "}
							<span
								className={telemetry.crossAgentPct >= 50 ? "font-semibold text-emergence-high" : "text-text-primary"}
							>
								{telemetry.crossAgentPct}%
							</span>
						</span>
						<span aria-hidden="true" className="text-text-quaternary">
							·
						</span>
						<span className="text-text-tertiary">
							Contradictions{" "}
							<span className={telemetry.contradictions > 0 ? "font-semibold text-error" : "text-text-primary"}>
								{telemetry.contradictions}
							</span>
						</span>
					</output>

					{isComplete && (
						<div className="animate-fade-in flex w-full flex-wrap items-center gap-2 pt-0.5 sm:w-auto sm:pt-0">
							<span className="pill pill-success text-[10.5px] font-semibold">Replay complete</span>
							<button
								type="button"
								onClick={handleRestart}
								className="btn-ghost min-h-[28px] pointer-coarse:min-h-11 px-2.5 py-1 text-[11px]"
							>
								Replay again
							</button>
							<button
								type="button"
								onClick={onExitReplay}
								className="btn-primary min-h-[28px] pointer-coarse:min-h-11 px-3 py-1 text-[11px]"
							>
								Explore Summary
							</button>
						</div>
					)}
				</div>
			</div>

			<div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
				{announcement}
			</div>
		</div>
	);
}
