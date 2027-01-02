import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { applyRecordedEvent, initialSSEState, type RecordedSSEEvent } from "../lib/sse-reducer";
import {
	advanceReplayState,
	buildTimeline,
	computeNextDelayMs,
	computePlayTransition,
	computeStateAtIndex,
	computeTotalVirtualMs,
	computeVirtualMsAtIndex,
	DEFAULT_REPLAY_SPEED,
	type ReplayStateCursor,
	resolveInitialReplayIndex,
} from "./useReplayController";

const bundledFixtureCache = new Map<string, RecordedSSEEvent[]>();

function loadBundledEvents(slug: string): RecordedSSEEvent[] {
	let cached = bundledFixtureCache.get(slug);
	if (!cached) {
		const rawText = readFileSync(resolve(process.cwd(), `frontend/public/demo-runs/${slug}/sse-events.jsonl`), "utf8");
		cached = rawText
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as RecordedSSEEvent);
		bundledFixtureCache.set(slug, cached);
	}
	return cached;
}

function makeRecordedStream(): RecordedSSEEvent[] {
	const events: RecordedSSEEvent[] = [
		{
			t: 0,
			event: "snapshot",
			data: {
				roundState: {
					round_number: 1,
					round_phase: "active",
					agents_ready: [],
					started_at: "2026-03-14T17:35:00.000Z",
				},
				agents: [
					{
						agent_id: "financial",
						status: "thinking",
						current_task: "Round 1",
						current_round: 1,
						findings_count: 0,
						last_heartbeat: "2026-03-14T17:35:00.000Z",
					},
				],
				findings: [],
				connections: [],
				theses: [],
				activity: [],
				status: "running",
			},
		},
		{ t: 50, event: "heartbeat", data: "" },
	];

	for (let i = 1; i <= 50; i++) {
		events.push({
			t: i * 100,
			event: "finding:created",
			data: {
				finding: {
					id: `f-${i}`,
					agent_id: i % 2 === 0 ? "legal" : "financial",
					round: i > 25 ? 2 : 1,
					category: "valuation",
					title: `Finding ${i}`,
					description: `Detail ${i}`,
					confidence: 0.8,
					tags: [],
					references: [],
					parent_finding_id: null,
					created_at: `2026-03-14T17:35:${String(i % 60).padStart(2, "0")}.000Z`,
				},
			},
		});
		if (i === 10) {
			events.push({
				t: i * 100 + 10,
				event: "connection:created",
				data: {
					connection: {
						id: "c-supports",
						from_finding_id: "f-1",
						to_finding_id: "f-2",
						relationship: "supports",
						strength: 0.8,
						reasoning: "Aligned",
						created_by: "financial",
						round: 1,
						created_at: "2026-03-14T17:35:11.000Z",
					},
				},
			});
		}
		if (i === 15) {
			events.push({
				t: i * 100 + 15,
				event: "connection:created",
				data: {
					connection: {
						id: "c-contra-1",
						from_finding_id: "f-2",
						to_finding_id: "f-3",
						relationship: "contradicts",
						strength: 0.9,
						reasoning: "Conflict",
						created_by: "legal",
						round: 1,
						created_at: "2026-03-14T17:35:16.000Z",
					},
				},
			});
		}
		if (i === 25) {
			events.push({ t: i * 100 + 20, event: "round:advanced", data: { from: 1, to: 2, agent_id: "financial" } });
		}
		if (i === 45) {
			events.push({
				t: i * 100 + 30,
				event: "thesis:created",
				data: {
					thesis: {
						id: "th-1",
						title: "Synthesized Thesis",
						thesis: "Core thesis",
						evidence: [{ finding_id: "f-1", reasoning: "Anchor", relevance: "primary" }],
						connections_used: [],
						confidence: 0.85,
						market_size: null,
						timing: null,
						risks: [],
						votes: [],
						status: "proposed",
						created_by: "financial",
						created_at: "2026-03-14T17:39:00.000Z",
					},
				},
			});
		}
	}

	events.push({ t: 6000, event: "task:completed", data: { taskId: "demo-run" } });
	return events;
}

describe("useReplayController timeline & scrubbing", () => {
	it("filters heartbeats, emits contradiction markers, and reconstructs exact state across checkpoints", () => {
		const raw = makeRecordedStream();
		const timeline = buildTimeline(raw, new Map());

		expect(timeline.events.every((e) => e.event !== "heartbeat")).toBe(true);
		expect(timeline.events).toHaveLength(raw.length - 1);

		expect(timeline.roundBoundaries.map((b) => b.round)).toEqual([1, 2]);
		expect(timeline.markers.filter((m) => m.kind === "finding")).toHaveLength(50);
		expect(timeline.markers.filter((m) => m.kind === "contradiction")).toHaveLength(1);
		expect(timeline.markers.filter((m) => m.kind === "thesis")).toHaveLength(1);
		expect(timeline.markers.filter((m) => m.kind === "round")).toHaveLength(1);

		const probeIndices = [0, 12, 39, 40, 41, timeline.events.length - 1, 20, 48, 0];
		for (const idx of probeIndices) {
			let linear = initialSSEState;
			for (let i = 0; i <= idx; i++) {
				linear = applyRecordedEvent(linear, timeline.events[i], i);
			}
			const scrubbed = computeStateAtIndex(timeline, idx);
			expect(scrubbed).toEqual(linear);
		}
	});

	it("resolves deep-linked initial step and round options deterministically with clamping", () => {
		const timeline = buildTimeline(makeRecordedStream(), new Map());
		const round2Idx = timeline.roundBoundaries.find((b) => b.round === 2)?.index ?? -1;
		expect(round2Idx).toBeGreaterThan(0);

		expect(resolveInitialReplayIndex(timeline)).toBe(0);
		expect(resolveInitialReplayIndex(timeline, { step: 17 })).toBe(17);
		expect(resolveInitialReplayIndex(timeline, { step: -5 })).toBe(0);
		expect(resolveInitialReplayIndex(timeline, { step: 99999 })).toBe(timeline.events.length - 1);
		expect(resolveInitialReplayIndex(timeline, { round: 2 })).toBe(round2Idx);
		expect(resolveInitialReplayIndex(timeline, { round: 1 })).toBe(0);
		expect(resolveInitialReplayIndex(timeline, { round: 99 })).toBe(round2Idx);
		// Explicit step takes priority over round when both provided
		expect(resolveInitialReplayIndex(timeline, { step: 10, round: 2 })).toBe(10);

		const empty = buildTimeline([], new Map());
		expect(resolveInitialReplayIndex(empty, { step: 10 })).toBe(0);
		expect(computeStateAtIndex(empty, 5)).toEqual(initialSSEState);
	});

	it("emits exact contradiction markers on real bundled OpenAI replay stream", () => {
		const events = loadBundledEvents("openai-acquisition");

		const timeline = buildTimeline(events, new Map());
		const contradictionMarkers = timeline.markers.filter((m) => m.kind === "contradiction");
		expect(contradictionMarkers.length).toBeGreaterThan(0);
		const finalState = computeStateAtIndex(timeline, timeline.events.length - 1);
		const actualContradictions = finalState.connections.filter((c) => c.relationship === "contradicts").length;
		expect(contradictionMarkers).toHaveLength(actualContradictions);
	});

	it("deduplicates thesis:created markers and ignores question findings on synthetic and bundled Stripe streams", () => {
		const base = makeRecordedStream();
		const dupThesisEvt = base.find((e) => e.event === "thesis:created");
		expect(dupThesisEvt).toBeDefined();
		const withDupAndQuestion: RecordedSSEEvent[] = [
			...base.slice(0, -1),
			{
				t: 5200,
				event: "finding:created",
				data: {
					finding: {
						id: "q-phantom",
						agent_id: "financial",
						round: 2,
						category: "question",
						title: "Question: Phantom?",
						description: "Should be ignored",
						confidence: 0,
						tags: [],
						references: [],
						parent_finding_id: null,
						created_at: "2026-03-14T17:39:10.000Z",
					},
				},
			},
			{
				t: 5300,
				event: "thesis:created",
				data: dupThesisEvt?.data,
			},
			base[base.length - 1],
		];

		const synthTimeline = buildTimeline(withDupAndQuestion, new Map());
		expect(synthTimeline.markers.filter((m) => m.kind === "thesis")).toHaveLength(1);
		expect(synthTimeline.markers.filter((m) => m.kind === "finding")).toHaveLength(50);
		const synthFinal = computeStateAtIndex(synthTimeline, synthTimeline.events.length - 1);
		expect(synthFinal.findings.some((f) => f.id === "q-phantom")).toBe(false);
		expect(synthFinal.theses).toHaveLength(1);

		const stripeEvents = loadBundledEvents("stripe-ipo");
		const stripeTimeline = buildTimeline(stripeEvents, new Map());
		expect(stripeTimeline.events).toHaveLength(670);
		expect(stripeTimeline.markers.filter((m) => m.kind === "thesis")).toHaveLength(3);
		const stripeFinal = computeStateAtIndex(stripeTimeline, stripeTimeline.events.length - 1);
		expect(stripeFinal.findings).toHaveLength(20);
		expect(stripeFinal.findings.some((f) => f.category === "question")).toBe(false);
		expect(stripeFinal.theses).toHaveLength(3);
	});

	it("defaults replay speed to 8x and scales event pacing across speeds", () => {
		expect(DEFAULT_REPLAY_SPEED).toBe(8);
		const curr: RecordedSSEEvent = { t: 1000, event: "finding:created", data: {} };
		const nextVisual: RecordedSSEEvent = { t: 1050, event: "thesis:created", data: {} };
		const nextQuiet: RecordedSSEEvent = { t: 1050, event: "agent:status", data: {} };
		const nextLongGap: RecordedSSEEvent = { t: 9000, event: "finding:created", data: {} };

		expect(computeNextDelayMs(curr, nextVisual, 1)).toBe(520);
		expect(computeNextDelayMs(curr, nextVisual, 2)).toBe(260);
		expect(computeNextDelayMs(curr, nextQuiet, 1)).toBe(65);
		expect(computeNextDelayMs(curr, nextQuiet, 4)).toBe(24);
		expect(computeNextDelayMs(curr, nextQuiet, 8)).toBe(24);
		expect(computeNextDelayMs(curr, nextLongGap, 1)).toBe(1800);
		expect(computeNextDelayMs(curr, nextLongGap, 4)).toBe(450);

		const negativeDeltaNext: RecordedSSEEvent = { t: 500, event: "agent:status", data: {} };
		expect(computeNextDelayMs(curr, negativeDeltaNext, 1)).toBe(65);
	});

	it("matches computeStateAtIndex at every single index when stepping +1 across bundled OpenAI replay", () => {
		const events = loadBundledEvents("openai-acquisition");

		const timeline = buildTimeline(events, new Map());
		expect(timeline.events.length).toBeGreaterThan(100);

		let cursor: ReplayStateCursor | null = null;
		let nonGraphSteps = 0;

		for (let i = 0; i < timeline.events.length; i++) {
			const prevCursor = cursor;
			cursor = advanceReplayState(timeline, prevCursor, i);
			expect(cursor.index).toBe(i);
			expect(cursor.state).toEqual(computeStateAtIndex(timeline, i));

			const evtName = timeline.events[i].event;
			if (prevCursor && (evtName === "agent:status" || evtName === "activity:logged")) {
				nonGraphSteps++;
				expect(cursor.state.findings).toBe(prevCursor.state.findings);
				expect(cursor.state.connections).toBe(prevCursor.state.connections);
				expect(cursor.state.theses).toBe(prevCursor.state.theses);
			}
		}

		expect(nonGraphSteps).toBeGreaterThan(500);
	});

	it("preserves array references on non-graph steps and updates only the affected collection on graph steps", () => {
		const events: RecordedSSEEvent[] = [
			{
				t: 0,
				event: "snapshot",
				data: {
					roundState: {
						round_number: 1,
						round_phase: "active",
						agents_ready: [],
						started_at: "2026-03-14T17:35:00.000Z",
					},
					agents: [
						{
							agent_id: "financial",
							status: "thinking",
							current_task: "Init",
							current_round: 1,
							findings_count: 0,
							last_heartbeat: "2026-03-14T17:35:00.000Z",
						},
					],
					findings: [],
					connections: [],
					theses: [],
					activity: [],
					status: "running",
				},
			},
			{
				t: 100,
				event: "finding:created",
				data: {
					finding: {
						id: "f-1",
						agent_id: "financial",
						round: 1,
						category: "valuation",
						title: "Finding 1",
						description: "Detail 1",
						confidence: 0.8,
						tags: [],
						references: [],
						parent_finding_id: null,
						created_at: "2026-03-14T17:35:01.000Z",
					},
				},
			},
			{
				t: 150,
				event: "agent:status",
				data: { agent_id: "financial", status: "thinking", task: "Checking filings" },
			},
			{
				t: 200,
				event: "activity:logged",
				data: {
					id: 101,
					agent_id: "financial",
					round: 1,
					action: "search",
					summary: "Reviewed 10-K",
					created_at: "2026-03-14T17:35:02.000Z",
				},
			},
			{
				t: 300,
				event: "connection:created",
				data: {
					connection: {
						id: "c-1",
						from_finding_id: "f-1",
						to_finding_id: "f-1",
						relationship: "supports",
						strength: 0.9,
						reasoning: "Corroborated",
						created_by: "financial",
						round: 1,
						created_at: "2026-03-14T17:35:03.000Z",
					},
				},
			},
			{
				t: 400,
				event: "thesis:created",
				data: {
					thesis: {
						id: "th-1",
						title: "Core Thesis",
						thesis: "Thesis summary",
						evidence: [{ finding_id: "f-1", reasoning: "Primary", relevance: "primary" }],
						connections_used: [],
						confidence: 0.85,
						market_size: null,
						timing: null,
						risks: [],
						votes: [],
						status: "proposed",
						created_by: "financial",
						created_at: "2026-03-14T17:35:04.000Z",
					},
				},
			},
		];

		const timeline = buildTimeline(events, new Map());

		const at0 = advanceReplayState(timeline, null, 0);
		expect(advanceReplayState(timeline, at0, 0)).toBe(at0);

		// Index 1: finding:created -> new findings, unchanged connections & theses
		const at1 = advanceReplayState(timeline, at0, 1);
		expect(at1.state.findings).not.toBe(at0.state.findings);
		expect(at1.state.connections).toBe(at0.state.connections);
		expect(at1.state.theses).toBe(at0.state.theses);

		// Index 2: agent:status -> all graph collections reference-equal
		const at2 = advanceReplayState(timeline, at1, 2);
		expect(at2.state.findings).toBe(at1.state.findings);
		expect(at2.state.connections).toBe(at1.state.connections);
		expect(at2.state.theses).toBe(at1.state.theses);
		expect(at2.state.agents).not.toBe(at1.state.agents);

		// Index 3: activity:logged -> all graph collections reference-equal
		const at3 = advanceReplayState(timeline, at2, 3);
		expect(at3.state.findings).toBe(at2.state.findings);
		expect(at3.state.connections).toBe(at2.state.connections);
		expect(at3.state.theses).toBe(at2.state.theses);
		expect(at3.state.activity).not.toBe(at2.state.activity);

		// Index 4: connection:created -> new connections, unchanged findings & theses
		const at4 = advanceReplayState(timeline, at3, 4);
		expect(at4.state.findings).toBe(at3.state.findings);
		expect(at4.state.connections).not.toBe(at3.state.connections);
		expect(at4.state.theses).toBe(at3.state.theses);

		// Index 5: thesis:created -> new theses, unchanged findings & connections
		const at5 = advanceReplayState(timeline, at4, 5);
		expect(at5.state.findings).toBe(at4.state.findings);
		expect(at5.state.connections).toBe(at4.state.connections);
		expect(at5.state.theses).not.toBe(at4.state.theses);

		// Scrubbing backward falls back to computeStateAtIndex cleanly
		const scrubbedBack = advanceReplayState(timeline, at5, 1);
		expect(scrubbedBack.index).toBe(1);
		expect(scrubbedBack.state).toEqual(computeStateAtIndex(timeline, 1));
	});

	it("computes exact event virtual timestamps at sampled indices instead of linear interpolation", () => {
		const empty = buildTimeline([], new Map());
		expect(computeVirtualMsAtIndex(null, 0)).toBe(0);
		expect(computeVirtualMsAtIndex(empty, 5)).toBe(0);

		const loadBundledTimeline = (slug: string) => buildTimeline(loadBundledEvents(slug), new Map());

		const openAi = loadBundledTimeline("openai-acquisition");
		const openAiMaxIdx = openAi.events.length - 1;
		const openAiMidIdx = Math.floor(openAiMaxIdx / 2);
		const openAiTotalMs = openAi.endT - openAi.startT;

		expect(computeVirtualMsAtIndex(openAi, -10)).toBe(0);
		expect(computeVirtualMsAtIndex(openAi, Number.NaN)).toBe(0);
		expect(computeVirtualMsAtIndex(openAi, 0)).toBe(0);
		expect(computeVirtualMsAtIndex(openAi, openAiMaxIdx)).toBe(openAiTotalMs);
		expect(computeVirtualMsAtIndex(openAi, openAiMaxIdx + 50)).toBe(openAiTotalMs);

		for (const idx of [0, 100, openAiMidIdx, 600, openAiMaxIdx]) {
			const expectedElapsed = Math.max(0, openAi.events[idx].t - openAi.startT);
			expect(computeVirtualMsAtIndex(openAi, idx)).toBe(expectedElapsed);
		}
		const openAiMidLinear = Math.round((openAiMidIdx / openAiMaxIdx) * openAiTotalMs);
		expect(computeVirtualMsAtIndex(openAi, openAiMidIdx)).not.toBe(openAiMidLinear);

		const spaceX = loadBundledTimeline("spacex-investment");
		const spaceXMaxIdx = spaceX.events.length - 1;
		const spaceXTotalMs = spaceX.endT - spaceX.startT;
		const spaceXSampleIdx = 201;
		const spaceXExpected = Math.max(0, spaceX.events[spaceXSampleIdx].t - spaceX.startT);
		const spaceXLinear = Math.round((spaceXSampleIdx / spaceXMaxIdx) * spaceXTotalMs);

		expect(computeVirtualMsAtIndex(spaceX, spaceXSampleIdx)).toBe(spaceXExpected);
		expect(computeVirtualMsAtIndex(spaceX, spaceXSampleIdx)).not.toBe(spaceXLinear);
	});

	it("handles 0-event and 1-event timelines without bounce-restarting playback", () => {
		const heartbeatOnly = buildTimeline([{ t: 100, event: "heartbeat", data: "" }], new Map());
		expect(heartbeatOnly.events).toHaveLength(0);
		expect(resolveInitialReplayIndex(heartbeatOnly, { step: 3, round: 2 })).toBe(0);
		expect(computeStateAtIndex(heartbeatOnly, 0)).toEqual(initialSSEState);
		expect(advanceReplayState(heartbeatOnly, null, 0).state).toEqual(initialSSEState);
		expect(computeVirtualMsAtIndex(heartbeatOnly, 0)).toBe(0);
		expect(computePlayTransition(0, 0)).toEqual({ nextIndex: 0, shouldPlay: false });

		const singleEventStream: RecordedSSEEvent[] = [
			{
				t: 1000,
				event: "snapshot",
				data: {
					roundState: {
						round_number: 1,
						round_phase: "complete",
						agents_ready: [],
						started_at: "2026-03-14T17:35:00.000Z",
					},
					agents: [],
					findings: [],
					connections: [],
					theses: [],
					activity: [],
					status: "completed",
				},
			},
		];
		const single = buildTimeline(singleEventStream, new Map());
		expect(single.events).toHaveLength(1);
		expect(resolveInitialReplayIndex(single, { step: 5 })).toBe(0);
		expect(computeStateAtIndex(single, 0).status).toBe("completed");
		expect(computeVirtualMsAtIndex(single, 0)).toBe(0);

		// 1-event timeline stays paused at index 0 rather than setting playing=true
		expect(computePlayTransition(1, 0)).toEqual({ nextIndex: 0, shouldPlay: false });

		// Multi-event timelines play from current position or restart from 0 when at end
		expect(computePlayTransition(5, 2)).toEqual({ nextIndex: 2, shouldPlay: true });
		expect(computePlayTransition(5, 4)).toEqual({ nextIndex: 0, shouldPlay: true });
	});

	it("guards computeNextDelayMs, buildTimeline, and virtual ms calculations against NaN and non-finite timestamps", () => {
		const nanCurr = { t: Number.NaN, event: "finding:created", data: {} } as RecordedSSEEvent;
		const nanNextVisual = { t: Number.NaN, event: "thesis:created", data: {} } as RecordedSSEEvent;
		const nanNextQuiet = { t: Number.NaN, event: "agent:status", data: {} } as RecordedSSEEvent;
		const infNext = { t: Number.POSITIVE_INFINITY, event: "finding:created", data: {} } as RecordedSSEEvent;
		const validCurr: RecordedSSEEvent = { t: 1000, event: "finding:created", data: {} };

		expect(computeNextDelayMs(nanCurr, nanNextVisual, 1)).toBe(520);
		expect(computeNextDelayMs(validCurr, nanNextVisual, 1)).toBe(520);
		expect(computeNextDelayMs(nanCurr, nanNextQuiet, 1)).toBe(65);
		expect(computeNextDelayMs(validCurr, infNext, 1)).toBe(520);
		expect(computeNextDelayMs(validCurr, nanNextVisual, 8)).toBe(65);
		expect(computeNextDelayMs(validCurr, nanNextQuiet, 8)).toBe(24);

		const malformedTimeline = buildTimeline(
			[
				{ t: Number.NaN, event: "snapshot", data: {} },
				{ t: Number.POSITIVE_INFINITY, event: "agent:status", data: {} },
				{ t: Number.NaN, event: "task:completed", data: {} },
			],
			new Map(),
		);
		expect(malformedTimeline.startT).toBe(0);
		expect(malformedTimeline.endT).toBe(0);
		expect(computeTotalVirtualMs(malformedTimeline)).toBe(0);
		expect(computeTotalVirtualMs({ ...malformedTimeline, startT: 0, endT: Number.NaN })).toBe(0);
		expect(computeTotalVirtualMs(null)).toBe(0);
		expect(computeVirtualMsAtIndex(malformedTimeline, 0)).toBe(0);
		expect(computeVirtualMsAtIndex(malformedTimeline, 1)).toBe(0);
		expect(computeVirtualMsAtIndex(malformedTimeline, 2)).toBe(0);
	});
});
