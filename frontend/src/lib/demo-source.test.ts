import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeThesisDetail } from "./compute-thesis-detail";
import {
	clearDemoCache,
	type DemoRunIndexEntry,
	FLAGSHIP_DEMO_ID,
	loadDemoEvents,
	loadDemoIndex,
	loadDemoSnapshot,
	loadDemoSummary,
	onClearDemoCache,
	resolveDemoSlug,
	toDemoTaskSummaries,
} from "./demo-source";
import { buildAnalysisExportJson, buildExecutiveBriefMarkdown } from "./export-brief";
import { answerOfflineQuestion } from "./offline-followup";
import type { RecordedSSEEvent } from "./sse-reducer";
import type { StructuredSummary, TaskState } from "./types";

const DEMO_DIR = resolve(process.cwd(), "frontend/public/demo-runs");
const EXPECTED_SLUGS = ["openai-acquisition", "spacex-investment", "stripe-ipo"] as const;

describe("demo-source bundled datasets", () => {
	it("parses index.json cleanly with all 3 flagship analyses and zero /api/ strings", () => {
		const rawIndex = readFileSync(resolve(DEMO_DIR, "index.json"), "utf8");
		expect(rawIndex).not.toContain("/api/");

		const entries = JSON.parse(rawIndex) as DemoRunIndexEntry[];
		expect(entries.map((e) => e.id)).toEqual([...EXPECTED_SLUGS]);
		expect(entries.some((e) => e.id === FLAGSHIP_DEMO_ID)).toBe(true);

		const summaries = toDemoTaskSummaries(entries);
		expect(summaries).toHaveLength(3);
		for (const item of summaries) {
			expect(item.status).toBe("completed");
			expect(item.selectedAgents).toHaveLength(5);
			expect(item.title.length).toBeGreaterThan(5);
		}
	});

	it("validates snapshot.json, summary.json, and sse-events.jsonl across all 3 bundled demo runs", () => {
		const indexEntries = JSON.parse(readFileSync(resolve(DEMO_DIR, "index.json"), "utf8")) as DemoRunIndexEntry[];
		const validResolutions = new Set(["resolved", "unresolved", "partially_resolved"]);

		for (const slug of EXPECTED_SLUGS) {
			const entry = indexEntries.find((e) => e.id === slug);
			expect(entry).toBeDefined();
			const metadataRaw = readFileSync(resolve(DEMO_DIR, slug, "metadata.json"), "utf8");
			expect(metadataRaw.endsWith("\n")).toBe(true);
			const metadata = JSON.parse(metadataRaw) as DemoRunIndexEntry["metadata"];

			const snapshotRaw = readFileSync(resolve(DEMO_DIR, slug, "snapshot.json"), "utf8");
			const summaryRaw = readFileSync(resolve(DEMO_DIR, slug, "summary.json"), "utf8");
			const eventsRaw = readFileSync(resolve(DEMO_DIR, slug, "sse-events.jsonl"), "utf8");

			expect(snapshotRaw).not.toContain("/api/");
			expect(summaryRaw).not.toContain("/api/");
			expect(eventsRaw).not.toContain("/api/");

			const snapshot = JSON.parse(snapshotRaw) as TaskState;
			expect(snapshot.selectedAgents).toEqual(metadata.selectedAgents);
			expect(snapshot.findings.length).toBeGreaterThan(0);
			expect(snapshot.connections.length).toBeGreaterThan(0);
			expect(snapshot.theses.length).toBeGreaterThan(0);
			expect(snapshot.agents.length).toBeGreaterThanOrEqual(5);
			expect((snapshot.agentMeta ?? []).length).toBeGreaterThanOrEqual(5);

			const findingIds = new Set(snapshot.findings.map((f) => f.id));
			for (const thesis of snapshot.theses) {
				for (const vote of thesis.votes) {
					for (const evId of vote.supporting_evidence ?? []) {
						expect(findingIds.has(evId)).toBe(true);
					}
				}
			}

			const wrappedSummary = JSON.parse(summaryRaw) as {
				summary?: StructuredSummary;
			} & Partial<StructuredSummary>;
			const summary = (wrappedSummary.summary ?? wrappedSummary) as StructuredSummary;
			expect(summary.headline.length).toBeGreaterThan(10);
			expect(summary.overview.length).toBeGreaterThan(20);
			expect(summary.stats.findings).toBe(snapshot.findings.length);
			expect(summary.stats.connections).toBe(snapshot.connections.length);
			expect(summary.stats.theses).toBe(snapshot.theses.length);
			expect(entry?.stats?.rounds).toBe(summary.stats.roundsCompleted);
			expect(summary.recommendations.length).toBeGreaterThan(0);
			expect(summary.riskMatrix.length).toBeGreaterThan(0);
			for (const debate of summary.keyDebates ?? []) {
				expect(validResolutions.has(debate.resolution)).toBe(true);
			}

			const lines = eventsRaw
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean);
			expect(lines.length).toBeGreaterThan(50);

			const events = lines.map((line) => JSON.parse(line) as RecordedSSEEvent);
			const playableEvents = events.filter((e) => e.event !== "heartbeat");
			expect(metadata.eventCount).toBe(playableEvents.length);
			expect(entry?.metadata.eventCount).toBe(playableEvents.length);
			expect(events[0]?.event).toBe("snapshot");
			expect(events.some((e) => e.event === "finding:created")).toBe(true);
			expect(events.some((e) => e.event === "connection:created")).toBe(true);
			expect(events.some((e) => e.event === "thesis:created")).toBe(true);
			expect(events.some((e) => e.event === "task:completed")).toBe(true);
		}
	});
});

describe("demo-source in-flight request deduplication", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		clearDemoCache();
	});

	it("coalesces concurrent loadDemoSnapshot calls into a single fetch and isolates caller aborts", async () => {
		clearDemoCache();
		const indexEntries = JSON.parse(readFileSync(resolve(DEMO_DIR, "index.json"), "utf8")) as DemoRunIndexEntry[];
		const snapshotPayload = JSON.parse(
			readFileSync(resolve(DEMO_DIR, FLAGSHIP_DEMO_ID, "snapshot.json"), "utf8"),
		) as TaskState;

		let resolveSnapshotFetch = () => {};
		const snapshotGate = new Promise<void>((resolveGate) => {
			resolveSnapshotFetch = resolveGate;
		});

		const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "/demo-runs/index.json") {
				return new Response(JSON.stringify(indexEntries), { status: 200 });
			}
			if (url === `/demo-runs/${FLAGSHIP_DEMO_ID}/snapshot.json`) {
				await snapshotGate;
				return new Response(JSON.stringify(snapshotPayload), { status: 200 });
			}
			return new Response("Not Found", { status: 404 });
		});

		const abortedController = new AbortController();
		const activeController = new AbortController();

		const p1 = loadDemoSnapshot(FLAGSHIP_DEMO_ID, abortedController.signal);
		const p2 = loadDemoSnapshot(FLAGSHIP_DEMO_ID, activeController.signal);
		const p3 = loadDemoSnapshot(FLAGSHIP_DEMO_ID);

		abortedController.abort();
		await expect(p1).rejects.toThrow();

		resolveSnapshotFetch();
		const [res2, res3] = await Promise.all([p2, p3]);

		expect(res2.taskId).toBe(FLAGSHIP_DEMO_ID);
		expect(res3).toBe(res2);

		const snapshotCalls = fetchMock.mock.calls.filter(([input]) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			return url === `/demo-runs/${FLAGSHIP_DEMO_ID}/snapshot.json`;
		});
		const indexCalls = fetchMock.mock.calls.filter(([input]) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			return url === "/demo-runs/index.json";
		});
		expect(indexCalls).toHaveLength(1);
		expect(snapshotCalls).toHaveLength(1);
	});

	it("prevents pre-clear in-flight fetches from repopulating or evicting post-clear cache entries", async () => {
		clearDemoCache();
		const indexEntries = JSON.parse(readFileSync(resolve(DEMO_DIR, "index.json"), "utf8")) as DemoRunIndexEntry[];
		const snapshotPayload = JSON.parse(
			readFileSync(resolve(DEMO_DIR, FLAGSHIP_DEMO_ID, "snapshot.json"), "utf8"),
		) as TaskState;

		let resolveFirst = () => {};
		const firstGate = new Promise<void>((r) => {
			resolveFirst = r;
		});
		let notifyFirstStarted = () => {};
		const firstStarted = new Promise<void>((r) => {
			notifyFirstStarted = r;
		});
		let resolveSecond = () => {};
		const secondGate = new Promise<void>((r) => {
			resolveSecond = r;
		});
		let notifySecondStarted = () => {};
		const secondStarted = new Promise<void>((r) => {
			notifySecondStarted = r;
		});
		let snapshotCallCount = 0;

		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "/demo-runs/index.json") {
				return new Response(JSON.stringify(indexEntries), { status: 200 });
			}
			if (url === `/demo-runs/${FLAGSHIP_DEMO_ID}/snapshot.json`) {
				snapshotCallCount++;
				if (snapshotCallCount === 1) {
					notifyFirstStarted();
					await firstGate;
					return new Response(JSON.stringify({ ...snapshotPayload, title: "Stale Snapshot" }), { status: 200 });
				}
				notifySecondStarted();
				await secondGate;
				return new Response(JSON.stringify({ ...snapshotPayload, title: "Fresh Snapshot" }), { status: 200 });
			}
			return new Response("Not Found", { status: 404 });
		});

		const stalePromise = loadDemoSnapshot(FLAGSHIP_DEMO_ID);
		await firstStarted;

		clearDemoCache();
		const freshPromise1 = loadDemoSnapshot(FLAGSHIP_DEMO_ID);
		await secondStarted;

		// Pre-clear fetch settles while fresh fetch is still pending
		resolveFirst();
		const staleResult = await stalePromise;
		expect(staleResult.title).toBe("Stale Snapshot");

		// A concurrent caller after stale settlement must coalesce onto freshPromise1, not issue fetch #3 or read stale
		const freshPromise2 = loadDemoSnapshot(FLAGSHIP_DEMO_ID);
		resolveSecond();
		const [fresh1, fresh2] = await Promise.all([freshPromise1, freshPromise2]);
		expect(fresh1.title).toBe("Fresh Snapshot");
		expect(fresh2).toBe(fresh1);
		expect(snapshotCallCount).toBe(2);
	});
});

describe("demo-source resolution, event parsing, and summary caching", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		clearDemoCache();
	});

	it("resolveDemoSlug resolves both canonical slugs and recorded metadata.taskId UUIDs", async () => {
		clearDemoCache();
		const indexEntries = JSON.parse(readFileSync(resolve(DEMO_DIR, "index.json"), "utf8")) as DemoRunIndexEntry[];
		const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "/demo-runs/index.json") {
				return new Response(JSON.stringify(indexEntries), { status: 200 });
			}
			return new Response("Not Found", { status: 404 });
		});

		for (const entry of indexEntries) {
			expect(await resolveDemoSlug(entry.id)).toBe(entry.id);
			expect(await resolveDemoSlug(entry.metadata.taskId)).toBe(entry.id);
		}
		expect(await resolveDemoSlug("non-existent-demo-id")).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("loadDemoEvents skips malformed JSONL lines gracefully, caches parsed events, and surfaces HTTP/lookup errors", async () => {
		clearDemoCache();
		const indexEntries = JSON.parse(readFileSync(resolve(DEMO_DIR, "index.json"), "utf8")) as DemoRunIndexEntry[];
		const flagshipEntry = indexEntries.find((e) => e.id === FLAGSHIP_DEMO_ID);
		expect(flagshipEntry).toBeDefined();

		const mixedJsonl = [
			"",
			"   ",
			JSON.stringify({ event: "snapshot", data: { taskId: FLAGSHIP_DEMO_ID }, t: 0 }),
			"{malformed json line",
			"null",
			"123",
			JSON.stringify({ notAnEvent: true, t: 10 }),
			JSON.stringify({ event: "finding:created", data: { id: "f-1" }, t: 50 }),
			JSON.stringify({ event: "task:completed", data: {}, t: 100 }),
		].join("\n");

		let eventsFetches = 0;
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "/demo-runs/index.json") {
				return new Response(JSON.stringify(indexEntries), { status: 200 });
			}
			if (url === `/demo-runs/${FLAGSHIP_DEMO_ID}/sse-events.jsonl`) {
				eventsFetches++;
				return new Response(mixedJsonl, { status: 200 });
			}
			return new Response("Not Found", { status: 404 });
		});

		const first = await loadDemoEvents(FLAGSHIP_DEMO_ID);
		expect(first.map((e) => e.event)).toEqual(["snapshot", "finding:created", "task:completed"]);

		// Second call by recorded UUID hits the slug cache without refetching
		const second = await loadDemoEvents(flagshipEntry?.metadata.taskId ?? FLAGSHIP_DEMO_ID);
		expect(second).toBe(first);
		expect(eventsFetches).toBe(1);

		await expect(loadDemoEvents("unknown-slug")).rejects.toThrow('Demo replay stream for "unknown-slug" not found');
		await expect(loadDemoEvents("spacex-investment")).rejects.toThrow(
			'Demo replay stream for "spacex-investment" not found',
		);
	});

	it("loadDemoSummary caches across slug and UUID lookups, unwraps summary envelopes, and recovers after HTTP errors", async () => {
		clearDemoCache();
		const indexEntries = JSON.parse(readFileSync(resolve(DEMO_DIR, "index.json"), "utf8")) as DemoRunIndexEntry[];
		const flagshipEntry = indexEntries.find((e) => e.id === FLAGSHIP_DEMO_ID);
		expect(flagshipEntry).toBeDefined();
		const rawSummary = JSON.parse(readFileSync(resolve(DEMO_DIR, FLAGSHIP_DEMO_ID, "summary.json"), "utf8")) as {
			summary?: StructuredSummary;
		} & Partial<StructuredSummary>;
		const unwrapped = (rawSummary.summary ?? rawSummary) as StructuredSummary;

		let summaryFetches = 0;
		let stripeSummaryFetches = 0;
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "/demo-runs/index.json") {
				return new Response(JSON.stringify(indexEntries), { status: 200 });
			}
			if (url === `/demo-runs/${FLAGSHIP_DEMO_ID}/summary.json`) {
				summaryFetches++;
				return new Response(JSON.stringify({ summary: unwrapped }), { status: 200 });
			}
			if (url === "/demo-runs/stripe-ipo/summary.json") {
				stripeSummaryFetches++;
				if (stripeSummaryFetches === 1) {
					return new Response("Internal Server Error", { status: 500 });
				}
				return new Response(JSON.stringify(unwrapped), { status: 200 });
			}
			return new Response("Not Found", { status: 404 });
		});

		const [s1, s2] = await Promise.all([
			loadDemoSummary(FLAGSHIP_DEMO_ID),
			loadDemoSummary(flagshipEntry?.metadata.taskId ?? FLAGSHIP_DEMO_ID),
		]);
		expect(s1.headline).toBe(unwrapped.headline);
		expect(s2).toBe(s1);
		expect(summaryFetches).toBe(1);

		// Subsequent cached read does not refetch
		const s3 = await loadDemoSummary(FLAGSHIP_DEMO_ID);
		expect(s3).toBe(s1);
		expect(summaryFetches).toBe(1);

		// Unknown task rejects cleanly
		await expect(loadDemoSummary("does-not-exist")).rejects.toThrow('Demo summary for "does-not-exist" not found');

		// Transient HTTP failure is not cached and succeeds on retry with raw unwrapped payload
		await expect(loadDemoSummary("stripe-ipo")).rejects.toThrow('Demo summary for "stripe-ipo" not found');
		const recovered = await loadDemoSummary("stripe-ipo");
		expect(recovered.headline).toBe(unwrapped.headline);
		expect(stripeSummaryFetches).toBe(2);
	});

	it("notifies registered onClearDemoCache listeners when clearDemoCache runs and supports unsubscribe", () => {
		const listener = vi.fn();
		const unsubscribe = onClearDemoCache(listener);

		clearDemoCache();
		expect(listener).toHaveBeenCalledTimes(1);

		unsubscribe();
		clearDemoCache();
		expect(listener).toHaveBeenCalledTimes(1);
	});
});

describe("demo-source malformed payload resilience and zero-/api/ E2E pipeline", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		clearDemoCache();
	});

	it("rejects null or non-object payloads cleanly and defaults missing arrays safely", async () => {
		clearDemoCache();
		vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("null", { status: 200 }));
		await expect(loadDemoIndex()).rejects.toThrow("Invalid demo runs index payload");

		clearDemoCache();
		const minimalIndex = [
			null,
			"bad",
			{ id: "partial-run", metadata: { taskId: "partial-run", prompt: "Test" } },
			{ id: "null-run", metadata: { taskId: "null-run", prompt: "Null" } },
		];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "/demo-runs/index.json") {
				return new Response(JSON.stringify(minimalIndex), { status: 200 });
			}
			if (url === "/demo-runs/null-run/snapshot.json") {
				return new Response("null", { status: 200 });
			}
			if (url === "/demo-runs/null-run/summary.json") {
				return new Response(JSON.stringify({ summary: null }), { status: 200 });
			}
			if (url === "/demo-runs/partial-run/snapshot.json") {
				return new Response(
					JSON.stringify({
						title: "Partial",
						findings: [{ id: "f-1", agent_id: "financial", round: 1, title: "F1", description: "D1", confidence: 0.8 }],
						theses: [
							{ id: "t-1", title: "T1", thesis: "Body", confidence: 0.7, status: "proposed", created_by: "financial" },
						],
					}),
					{ status: 200 },
				);
			}
			if (url === "/demo-runs/partial-run/summary.json") {
				return new Response(JSON.stringify({ headline: "Partial Headline" }), { status: 200 });
			}
			if (url === "/demo-runs/partial-run/sse-events.jsonl") {
				return new Response(
					[
						JSON.stringify({ event: "snapshot", data: {} }),
						JSON.stringify({ event: "finding:created", data: {}, t: -10 }),
						JSON.stringify({ event: "agent:status", data: {}, t: 250 }),
						JSON.stringify({ event: "connection:created", data: {}, t: "bad" }),
						JSON.stringify({ event: "task:completed", data: {}, t: null }),
					].join("\n"),
					{ status: 200 },
				);
			}
			return new Response("Not Found", { status: 404 });
		});

		const entries = await loadDemoIndex();
		expect(entries.map((e) => e.id)).toEqual(["partial-run", "null-run"]);
		expect(entries[0].metadata.selectedAgents).toEqual([]);

		await expect(loadDemoSnapshot("null-run")).rejects.toThrow('Invalid demo analysis payload for "null-run"');
		await expect(loadDemoSummary("null-run")).rejects.toThrow('Invalid demo summary payload for "null-run"');

		const snapshot = await loadDemoSnapshot("partial-run");
		expect(snapshot.taskId).toBe("partial-run");
		expect(snapshot.connections).toEqual([]);
		expect(snapshot.agents).toEqual([]);
		expect(snapshot.activity).toEqual([]);
		expect(snapshot.findings[0].references).toEqual([]);
		expect(snapshot.findings[0].tags).toEqual([]);
		expect(snapshot.theses[0].evidence).toEqual([]);
		expect(snapshot.theses[0].votes).toEqual([]);
		expect(snapshot.theses[0].risks).toEqual([]);

		const summary = await loadDemoSummary("partial-run");
		expect(summary.headline).toBe("Partial Headline");
		expect(summary.riskMatrix).toEqual([]);
		expect(summary.recommendations).toEqual([]);
		expect(summary.sources).toEqual([]);
		expect(summary.tagOverlap).toEqual({ sharedTags: [], blindSpotTags: [] });

		const events = await loadDemoEvents("partial-run");
		expect(events.map((e) => e.t)).toEqual([0, 0, 250, 250, 250]);
	});

	it("runs full demo workflow across all 3 bundled runs with zero /api/ fetch calls", async () => {
		clearDemoCache();
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (!url.startsWith("/demo-runs/")) {
				throw new Error(`Unexpected non-demo fetch: ${url}`);
			}
			const relPath = url.slice("/demo-runs/".length);
			const content = readFileSync(resolve(DEMO_DIR, relPath), "utf8");
			return new Response(content, { status: 200 });
		});

		const index = await loadDemoIndex();
		expect(index.map((e) => e.id)).toEqual([...EXPECTED_SLUGS]);

		for (const slug of EXPECTED_SLUGS) {
			const [snapshot, summary, events] = await Promise.all([
				loadDemoSnapshot(slug),
				loadDemoSummary(slug),
				loadDemoEvents(slug),
			]);
			expect(snapshot.taskId).toBe(slug);
			expect(events.length).toBeGreaterThan(50);
			expect(events.every((e) => typeof e.t === "number" && Number.isFinite(e.t) && e.t >= 0)).toBe(true);

			const firstThesis = snapshot.theses[0];
			expect(firstThesis).toBeDefined();
			const thesisDetail = computeThesisDetail(snapshot, firstThesis.id);
			expect(thesisDetail?.thesis.id).toBe(firstThesis.id);

			const answer = answerOfflineQuestion("Where did agents disagree most?", snapshot, summary);
			expect(answer.length).toBeGreaterThan(40);

			const markdown = buildExecutiveBriefMarkdown(snapshot, summary);
			expect(markdown).toContain("## Executive Verdict");
			expect(markdown).toContain("## Key Sources");

			const exportedJson = JSON.parse(buildAnalysisExportJson(snapshot, summary)) as { schemaVersion: number };
			expect(exportedJson.schemaVersion).toBe(1);
		}

		const requestedUrls = fetchSpy.mock.calls.map(([input]) =>
			typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
		);
		expect(requestedUrls.length).toBeGreaterThan(0);
		expect(requestedUrls.every((url) => url.startsWith("/demo-runs/"))).toBe(true);
		expect(requestedUrls.some((url) => url.includes("/api/"))).toBe(false);
	});
});
