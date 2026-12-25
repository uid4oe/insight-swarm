import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PositionMap } from "../components/graph/graphBuilder";
import { buildAgentMap, getAgentColor } from "../lib/agents";
import { isAbortError } from "../lib/api";
import { loadDemoEvents, loadDemoSnapshot, onClearDemoCache } from "../lib/demo-source";
import { DEFAULT_REPLAY_SPEED, type RouteReplaySpeed } from "../lib/router";
import { applyRecordedEvent, initialSSEState, type RecordedSSEEvent, type SSEState } from "../lib/sse-reducer";

export type ReplaySpeed = RouteReplaySpeed;
export { DEFAULT_REPLAY_SPEED };

export interface ReplayInitialOptions {
	step?: number;
	round?: number;
	speed?: ReplaySpeed;
	autoPlay?: boolean;
}

export interface RoundBoundary {
	round: number;
	index: number;
}

export interface ReplayMarker {
	index: number;
	kind: "finding" | "thesis" | "round" | "contradiction";
	label?: string;
}

export interface ReplayTimeline {
	events: RecordedSSEEvent[];
	checkpoints: Map<number, SSEState>;
	roundBoundaries: RoundBoundary[];
	markers: ReplayMarker[];
	milestoneIndices: number[];
	pinnedPositions: PositionMap;
	startT: number;
	endT: number;
}

const CHECKPOINT_STRIDE = 40;
const MAX_EVENT_GAP_MS = 1800;
const MAX_TIMELINE_CACHE_ENTRIES = 6;
const EMPTY_ROUND_BOUNDARIES: RoundBoundary[] = [];
const EMPTY_MARKERS: ReplayMarker[] = [];

const timelineCache = new Map<string, ReplayTimeline>();
let timelineCacheEpoch = 0;

export function clearReplayTimelineCache(): void {
	timelineCacheEpoch++;
	timelineCache.clear();
}

onClearDemoCache(clearReplayTimelineCache);

function getCachedTimeline(taskId: string): ReplayTimeline | undefined {
	const cached = timelineCache.get(taskId);
	if (!cached) return undefined;
	timelineCache.delete(taskId);
	timelineCache.set(taskId, cached);
	return cached;
}

function setCachedTimeline(taskId: string, timeline: ReplayTimeline): void {
	if (timelineCache.has(taskId)) {
		timelineCache.delete(taskId);
	} else if (timelineCache.size >= MAX_TIMELINE_CACHE_ENTRIES) {
		const oldestKey = timelineCache.keys().next().value;
		if (oldestKey !== undefined) timelineCache.delete(oldestKey);
	}
	timelineCache.set(taskId, timeline);
}

const MILESTONE_EVENTS = new Set([
	"snapshot",
	"finding:created",
	"connection:created",
	"reaction:completed",
	"thesis:created",
	"thesis:voted",
	"round:advanced",
	"task:completed",
]);

const GRAPH_VISUAL_EVENTS = new Set([
	"finding:created",
	"connection:created",
	"thesis:created",
	"thesis:voted",
	"round:advanced",
]);

function getEventThesisId(evt: RecordedSSEEvent): string | undefined {
	if (evt.event !== "thesis:created") return undefined;
	const data = evt.data as { thesis?: { id?: string }; id?: string } | null;
	return data?.thesis?.id ?? data?.id;
}

function applyTimelineEvent(state: SSEState, evt: RecordedSSEEvent, index: number): SSEState {
	if (evt.event === "thesis:created") {
		const thesisId = getEventThesisId(evt);
		if (thesisId && state.theses.some((t) => t.id === thesisId)) {
			return state;
		}
	}
	return applyRecordedEvent(state, evt, index);
}

export function buildTimeline(rawEvents: RecordedSSEEvent[], pinnedPositions: PositionMap): ReplayTimeline {
	const events = rawEvents.filter((e) => e.event !== "heartbeat");
	const checkpoints = new Map<number, SSEState>();
	const roundBoundaries: RoundBoundary[] = [];
	const markers: ReplayMarker[] = [];
	const milestoneIndices: number[] = [];

	let state = initialSSEState;
	let highestRound = 0;
	const seenThesisIds = new Set<string>();

	for (let i = 0; i < events.length; i++) {
		const evt = events[i];
		let skipDuplicateThesis = false;
		let skipQuestionFinding = false;

		if (evt.event === "finding:created") {
			const data = evt.data as { finding?: { category?: string }; category?: string } | null;
			const category = data?.finding?.category ?? data?.category;
			if (category === "question") {
				skipQuestionFinding = true;
			}
		} else if (evt.event === "thesis:created") {
			const thesisId = getEventThesisId(evt);
			if (thesisId && seenThesisIds.has(thesisId)) {
				skipDuplicateThesis = true;
			} else if (thesisId) {
				seenThesisIds.add(thesisId);
			}
		}

		state = applyTimelineEvent(state, evt, i);
		if (evt.event === "snapshot") {
			for (const t of state.theses) seenThesisIds.add(t.id);
		}

		if (i % CHECKPOINT_STRIDE === 0 || i === events.length - 1) {
			checkpoints.set(i, state);
		}

		const currentRound = state.roundState?.round_number ?? 1;
		if (currentRound > highestRound) {
			highestRound = currentRound;
			roundBoundaries.push({ round: currentRound, index: i });
			if (currentRound > 1) {
				markers.push({ index: i, kind: "round", label: `R${currentRound}` });
			}
		}

		if (evt.event === "finding:created") {
			if (!skipQuestionFinding) {
				markers.push({ index: i, kind: "finding" });
			}
		} else if (evt.event === "thesis:created") {
			if (!skipDuplicateThesis) {
				markers.push({ index: i, kind: "thesis" });
			}
		} else if (evt.event === "connection:created") {
			const data = evt.data as { connection?: { relationship?: string }; relationship?: string } | null;
			const relationship = data?.connection?.relationship ?? data?.relationship;
			if (relationship === "contradicts") {
				markers.push({ index: i, kind: "contradiction" });
			}
		}

		if (!skipQuestionFinding && !skipDuplicateThesis && MILESTONE_EVENTS.has(evt.event)) {
			milestoneIndices.push(i);
		}
	}

	const firstT = events.length > 0 ? events[0].t : 0;
	const lastT = events.length > 0 ? events[events.length - 1].t : 0;
	const startT = Number.isFinite(firstT) && firstT >= 0 ? firstT : 0;
	const endT = Number.isFinite(lastT) && lastT >= startT ? lastT : startT;

	return {
		events,
		checkpoints,
		roundBoundaries,
		markers,
		milestoneIndices,
		pinnedPositions,
		startT,
		endT,
	};
}

export function resolveRoundIndex(roundBoundaries: ReadonlyArray<RoundBoundary>, round: number): number {
	const targetRound = Math.floor(round);
	if (targetRound <= 1) return 0;
	const exact = roundBoundaries.find((b) => b.round === targetRound);
	if (exact) return exact.index;
	const nextBoundary = roundBoundaries.find((b) => b.round > targetRound);
	if (nextBoundary) return nextBoundary.index;
	const lastBoundary = roundBoundaries[roundBoundaries.length - 1];
	return lastBoundary ? lastBoundary.index : 0;
}

export function resolveInitialReplayIndex(timeline: ReplayTimeline, options?: ReplayInitialOptions): number {
	if (timeline.events.length === 0) return 0;
	const maxIdx = timeline.events.length - 1;

	if (typeof options?.step === "number" && Number.isFinite(options.step)) {
		return Math.max(0, Math.min(Math.floor(options.step), maxIdx));
	}

	if (typeof options?.round === "number" && Number.isFinite(options.round)) {
		return resolveRoundIndex(timeline.roundBoundaries, options.round);
	}

	return 0;
}

export interface ReplayStateCursor {
	timeline: ReplayTimeline;
	index: number;
	state: SSEState;
}

export function computeStateAtIndex(timeline: ReplayTimeline, targetIndex: number): SSEState {
	if (timeline.events.length === 0) return initialSSEState;
	const clamped = Math.max(0, Math.min(targetIndex, timeline.events.length - 1));
	const exactCheckpoint = timeline.checkpoints.get(clamped);
	if (exactCheckpoint) return exactCheckpoint;
	const checkpointIndex = Math.floor(clamped / CHECKPOINT_STRIDE) * CHECKPOINT_STRIDE;
	let state = timeline.checkpoints.get(checkpointIndex) ?? initialSSEState;
	const start = timeline.checkpoints.has(checkpointIndex) ? checkpointIndex + 1 : 0;
	for (let i = start; i <= clamped; i++) {
		state = applyTimelineEvent(state, timeline.events[i], i);
	}
	return state;
}

export function advanceReplayState(
	timeline: ReplayTimeline,
	prev: ReplayStateCursor | null,
	targetIndex: number,
): ReplayStateCursor {
	if (timeline.events.length === 0) {
		if (prev && prev.timeline === timeline && prev.index === 0) {
			return prev;
		}
		return { timeline, index: 0, state: initialSSEState };
	}
	const clamped = Math.max(0, Math.min(targetIndex, timeline.events.length - 1));
	if (prev && prev.timeline === timeline) {
		if (clamped === prev.index) {
			return prev;
		}
		if (clamped === prev.index + 1) {
			return {
				timeline,
				index: clamped,
				state: applyTimelineEvent(prev.state, timeline.events[clamped], clamped),
			};
		}
	}
	return {
		timeline,
		index: clamped,
		state: computeStateAtIndex(timeline, clamped),
	};
}

export function computeNextDelayMs(current: RecordedSSEEvent, next: RecordedSSEEvent, speed: ReplaySpeed): number {
	const rawDelta = Number.isFinite(next.t - current.t) ? Math.max(0, next.t - current.t) : 0;
	const capped = Math.min(rawDelta, MAX_EVENT_GAP_MS);
	const floor = GRAPH_VISUAL_EVENTS.has(next.event) ? 520 : 65;
	const base = Math.max(floor, capped);
	return Math.max(24, Math.round(base / speed));
}

export function computeVirtualMsAtIndex(timeline: ReplayTimeline | null, index: number): number {
	if (!timeline || timeline.events.length === 0) return 0;
	const normalized = Number.isFinite(index) ? Math.floor(index) : 0;
	const clamped = Math.max(0, Math.min(normalized, timeline.events.length - 1));
	const diff = timeline.events[clamped].t - timeline.startT;
	return Number.isFinite(diff) ? Math.max(0, diff) : 0;
}

export function computeTotalVirtualMs(timeline: ReplayTimeline | null): number {
	if (!timeline) return 0;
	const diff = timeline.endT - timeline.startT;
	return Number.isFinite(diff) ? Math.max(0, diff) : 0;
}

export function computePlayTransition(
	totalEvents: number,
	currentIndex: number,
): { nextIndex: number; shouldPlay: boolean } {
	if (totalEvents <= 1) {
		return { nextIndex: 0, shouldPlay: false };
	}
	const nextIndex = currentIndex >= totalEvents - 1 ? 0 : Math.max(0, currentIndex);
	return { nextIndex, shouldPlay: true };
}

export interface ReplayController {
	loading: boolean;
	error: string | null;
	playing: boolean;
	speed: ReplaySpeed;
	currentIndex: number;
	totalEvents: number;
	isComplete: boolean;
	state: SSEState;
	roundBoundaries: RoundBoundary[];
	markers: ReplayMarker[];
	pinnedPositions: PositionMap | undefined;
	elapsedVirtualMs: number;
	totalVirtualMs: number;
	getVirtualMsAt: (index: number) => number;
	play: () => void;
	pause: () => void;
	togglePlay: () => void;
	restart: () => void;
	setSpeed: (speed: ReplaySpeed) => void;
	seekTo: (index: number) => void;
	stepForward: () => void;
	stepBackward: () => void;
	jumpToRound: (round: number) => void;
}

export function useReplayController(
	taskId: string | null,
	enabled: boolean,
	initialOptions?: ReplayInitialOptions,
): ReplayController {
	const [timelineEntry, setTimelineEntry] = useState<{ taskId: string; timeline: ReplayTimeline } | null>(null);
	const [loading, setLoading] = useState(() => Boolean(enabled && taskId));
	const [errorEntry, setErrorEntry] = useState<{ taskId: string; message: string } | null>(null);
	const [currentIndex, setCurrentIndex] = useState(0);
	const [playing, setPlaying] = useState(false);
	const [speed, setSpeed] = useState<ReplaySpeed>(initialOptions?.speed ?? DEFAULT_REPLAY_SPEED);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const lastStateRef = useRef<ReplayStateCursor | null>(null);
	const initialOptionsRef = useRef(initialOptions);
	initialOptionsRef.current = initialOptions;

	const timeline = enabled && taskId && timelineEntry?.taskId === taskId ? timelineEntry.timeline : null;
	const error = enabled && taskId && errorEntry?.taskId === taskId ? errorEntry.message : null;
	const effectiveLoading = loading || (Boolean(enabled && taskId) && timeline === null && error === null);

	useEffect(() => {
		if (!enabled || !taskId) {
			setTimelineEntry(null);
			setLoading(false);
			setErrorEntry(null);
			setPlaying(false);
			setCurrentIndex(0);
			return;
		}

		const cached = getCachedTimeline(taskId);
		if (cached) {
			const opts = initialOptionsRef.current;
			const startIndex = resolveInitialReplayIndex(cached, opts);
			const shouldAutoPlay = opts?.autoPlay !== false;
			setErrorEntry(null);
			setSpeed(opts?.speed ?? DEFAULT_REPLAY_SPEED);
			setTimelineEntry({ taskId, timeline: cached });
			setCurrentIndex(startIndex);
			setLoading(false);
			setPlaying(shouldAutoPlay && cached.events.length > 1 && startIndex < cached.events.length - 1);
			return;
		}

		const controller = new AbortController();
		const epoch = timelineCacheEpoch;
		setTimelineEntry(null);
		setLoading(true);
		setErrorEntry(null);
		setPlaying(false);
		setCurrentIndex(0);

		Promise.all([
			loadDemoEvents(taskId, controller.signal),
			loadDemoSnapshot(taskId, controller.signal),
			import("../components/graph/graphBuilder"),
		])
			.then(([events, snapshot, { computePinnedPositions }]) => {
				if (controller.signal.aborted) return;
				const opts = initialOptionsRef.current;
				const agentMap = buildAgentMap(snapshot.agentMeta);
				const pinned = computePinnedPositions(snapshot.findings, snapshot.connections, snapshot.theses, (agentId) =>
					getAgentColor(agentId, agentMap),
				);
				const built = buildTimeline(events, pinned);
				if (epoch === timelineCacheEpoch) {
					setCachedTimeline(taskId, built);
				}
				const startIndex = resolveInitialReplayIndex(built, opts);
				const shouldAutoPlay = opts?.autoPlay !== false;

				setSpeed(opts?.speed ?? DEFAULT_REPLAY_SPEED);
				setTimelineEntry({ taskId, timeline: built });
				setCurrentIndex(startIndex);
				setLoading(false);
				setPlaying(shouldAutoPlay && built.events.length > 1 && startIndex < built.events.length - 1);
			})
			.catch((e) => {
				if (isAbortError(e, controller.signal)) return;
				setErrorEntry({
					taskId,
					message: e instanceof Error ? e.message : "Failed to load replay data",
				});
				setLoading(false);
			});

		return () => controller.abort();
	}, [taskId, enabled]);

	const totalEvents = timeline?.events.length ?? 0;
	const isComplete = totalEvents > 0 && currentIndex >= totalEvents - 1;

	useEffect(() => {
		if (timerRef.current) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		if (!playing || !timeline || totalEvents <= 1) {
			if (playing) setPlaying(false);
			return;
		}
		if (currentIndex >= totalEvents - 1) {
			setPlaying(false);
			return;
		}

		const curr = timeline.events[currentIndex];
		const next = timeline.events[currentIndex + 1];
		const delay = computeNextDelayMs(curr, next, speed);

		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			setCurrentIndex((idx) => Math.min(idx + 1, totalEvents - 1));
		}, delay);

		return () => {
			if (timerRef.current) {
				clearTimeout(timerRef.current);
				timerRef.current = null;
			}
		};
	}, [playing, timeline, totalEvents, currentIndex, speed]);

	const state = useMemo(() => {
		if (!timeline) {
			lastStateRef.current = null;
			return initialSSEState;
		}
		const next = advanceReplayState(timeline, lastStateRef.current, currentIndex);
		lastStateRef.current = next;
		return next.state;
	}, [timeline, currentIndex]);

	const play = useCallback(() => {
		if (!timeline || timeline.events.length <= 1) {
			setPlaying(false);
			return;
		}
		setCurrentIndex((idx) => computePlayTransition(timeline.events.length, idx).nextIndex);
		setPlaying(true);
	}, [timeline]);

	const pause = useCallback(() => setPlaying(false), []);

	const togglePlay = useCallback(() => {
		if (playing) {
			setPlaying(false);
		} else {
			play();
		}
	}, [playing, play]);

	const restart = useCallback(() => {
		if (!timeline || timeline.events.length === 0) return;
		setCurrentIndex(0);
		setPlaying(timeline.events.length > 1);
	}, [timeline]);

	const seekTo = useCallback(
		(index: number) => {
			if (!timeline || timeline.events.length === 0) return;
			const clamped = Math.max(0, Math.min(index, timeline.events.length - 1));
			setCurrentIndex(clamped);
			if (clamped >= timeline.events.length - 1) {
				setPlaying(false);
			}
		},
		[timeline],
	);

	const stepForward = useCallback(() => {
		if (!timeline || timeline.events.length === 0) return;
		setPlaying(false);
		setCurrentIndex((idx) => {
			const nextMilestone = timeline.milestoneIndices.find((m) => m > idx);
			if (nextMilestone !== undefined) return nextMilestone;
			return Math.min(idx + 1, timeline.events.length - 1);
		});
	}, [timeline]);

	const stepBackward = useCallback(() => {
		if (!timeline || timeline.events.length === 0) return;
		setPlaying(false);
		setCurrentIndex((idx) => {
			for (let i = timeline.milestoneIndices.length - 1; i >= 0; i--) {
				if (timeline.milestoneIndices[i] < idx) return timeline.milestoneIndices[i];
			}
			return Math.max(0, idx - 1);
		});
	}, [timeline]);

	const jumpToRound = useCallback(
		(round: number) => {
			if (!timeline || timeline.events.length === 0) return;
			setCurrentIndex(resolveInitialReplayIndex(timeline, { round }));
		},
		[timeline],
	);

	const getVirtualMsAt = useCallback((index: number) => computeVirtualMsAtIndex(timeline, index), [timeline]);

	const elapsedVirtualMs = computeVirtualMsAtIndex(timeline, currentIndex);
	const totalVirtualMs = computeTotalVirtualMs(timeline);
	const roundBoundaries = timeline?.roundBoundaries ?? EMPTY_ROUND_BOUNDARIES;
	const markers = timeline?.markers ?? EMPTY_MARKERS;
	const pinnedPositions = timeline?.pinnedPositions;

	return useMemo<ReplayController>(
		() => ({
			loading: effectiveLoading,
			error,
			playing,
			speed,
			currentIndex,
			totalEvents,
			isComplete,
			state,
			roundBoundaries,
			markers,
			pinnedPositions,
			elapsedVirtualMs,
			totalVirtualMs,
			getVirtualMsAt,
			play,
			pause,
			togglePlay,
			restart,
			setSpeed,
			seekTo,
			stepForward,
			stepBackward,
			jumpToRound,
		}),
		[
			effectiveLoading,
			error,
			playing,
			speed,
			currentIndex,
			totalEvents,
			isComplete,
			state,
			roundBoundaries,
			markers,
			pinnedPositions,
			elapsedVirtualMs,
			totalVirtualMs,
			getVirtualMsAt,
			play,
			pause,
			togglePlay,
			restart,
			seekTo,
			stepForward,
			stepBackward,
			jumpToRound,
		],
	);
}
