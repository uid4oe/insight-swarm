import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import forceAtlas2 from "graphology-layout-forceatlas2";
import { describe, expect, it, vi } from "vitest";
import { buildAgentMap, getAgentColor } from "../../lib/agents";
import type { Connection, Finding, InvestmentThesis, TaskState } from "../../lib/types";
import { buildGraph, clearLayoutCache, computePinnedPositions } from "./graphBuilder";
import { mergeGraph } from "./graphMerge";

const findings: Finding[] = [
	{
		id: "f-1",
		agent_id: "financial",
		round: 1,
		category: "revenue",
		title: "Finding 1",
		description: "Desc 1",
		confidence: 0.9,
		tags: ["rev"],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-14T17:35:00.000Z",
	},
	{
		id: "f-2",
		agent_id: "legal",
		round: 1,
		category: "compliance",
		title: "Finding 2",
		description: "Desc 2",
		confidence: 0.75,
		tags: ["law"],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-14T17:36:00.000Z",
	},
	{
		id: "f-3",
		agent_id: "market",
		round: 2,
		category: "competition",
		title: "Finding 3",
		description: "Desc 3",
		confidence: 0.65,
		tags: ["mkt"],
		references: [],
		parent_finding_id: "f-1",
		created_at: "2026-03-14T17:37:00.000Z",
	},
];

const connections: Connection[] = [
	{
		id: "c-1",
		from_finding_id: "f-1",
		to_finding_id: "f-2",
		relationship: "contradicts",
		strength: 0.7,
		reasoning: "Conflict",
		created_by: "legal",
		round: 2,
		created_at: "2026-03-14T17:37:00.000Z",
	},
	{
		id: "c-2",
		from_finding_id: "f-3",
		to_finding_id: "f-1",
		relationship: "supports",
		strength: 0.85,
		reasoning: "Support",
		created_by: "market",
		round: 2,
		created_at: "2026-03-14T17:38:00.000Z",
	},
];

const theses: InvestmentThesis[] = [
	{
		id: "t-high",
		title: "Overconfident thesis",
		thesis: "Confidence exceeds 1",
		evidence: [
			{ finding_id: "f-1", reasoning: "A", relevance: "primary" },
			{ finding_id: "f-2", reasoning: "B", relevance: "supporting" },
			{ finding_id: "f-3", reasoning: "C", relevance: "contextual" },
		],
		connections_used: ["c-1"],
		confidence: 1.8,
		market_size: null,
		timing: null,
		risks: [],
		votes: [],
		status: "validated",
		created_by: "financial",
		created_at: "2026-03-14T17:40:00.000Z",
	},
	{
		id: "t-low",
		title: "Negative confidence thesis",
		thesis: "Confidence below 0",
		evidence: [{ finding_id: "f-2", reasoning: "B", relevance: "primary" }],
		connections_used: [],
		confidence: -0.4,
		market_size: null,
		timing: null,
		risks: [],
		votes: [],
		status: "proposed",
		created_by: "legal",
		created_at: "2026-03-14T17:41:00.000Z",
	},
];

const colorFn = (agentId: string) =>
	agentId === "financial" ? "#c084fc" : agentId === "legal" ? "#fb923c" : "#4ade80";

function countViewportOverlaps(
	graph: ReturnType<typeof buildGraph>,
	viewportWidth: number,
	viewportHeight: number,
): number {
	const nodes: Array<{ id: string; x: number; y: number; size: number }> = [];
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;

	graph.forEachNode((id, attrs) => {
		const x = attrs.x as number;
		const y = attrs.y as number;
		const size = attrs.size as number;
		nodes.push({ id, x, y, size });
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	});

	const graphSpan = Math.max(maxX - minX, maxY - minY, 1);
	const usableDim = Math.min(viewportWidth, viewportHeight);
	const scale = usableDim / graphSpan;

	let overlaps = 0;
	for (let i = 0; i < nodes.length; i++) {
		for (let j = i + 1; j < nodes.length; j++) {
			const dx = (nodes[j].x - nodes[i].x) * scale;
			const dy = (nodes[j].y - nodes[i].y) * scale;
			const distPx = Math.sqrt(dx * dx + dy * dy);
			if (distPx < nodes[i].size + nodes[j].size) {
				overlaps++;
			}
		}
	}
	return overlaps;
}

describe("graphBuilder & graphMerge", () => {
	it("produces deterministic node coordinates across repeated builds", () => {
		const g1 = buildGraph(findings, connections, theses, colorFn);
		const g2 = buildGraph(findings, connections, theses, colorFn);

		g1.forEachNode((id, attrs) => {
			expect(g2.getNodeAttribute(id, "x")).toBe(attrs.x);
			expect(g2.getNodeAttribute(id, "y")).toBe(attrs.y);
		});
	});

	it("clamps thesis and finding sizing consistently in buildGraph and mergeGraph", () => {
		const g = buildGraph(findings, connections, theses, colorFn);
		expect(g.getNodeAttribute("thesis:t-high", "confidence")).toBe(1);
		expect(g.getNodeAttribute("thesis:t-high", "size")).toBe(28);
		expect(g.getNodeAttribute("thesis:t-low", "confidence")).toBe(0);
		expect(g.getNodeAttribute("thesis:t-low", "size")).toBe(20);
		expect(g.getNodeAttribute("f-1", "size")).toBeCloseTo(9 + 0.9 * 8);

		const incremental = buildGraph(findings.slice(0, 1), [], [], colorFn);
		mergeGraph(incremental, findings, connections, theses, colorFn);
		expect(incremental.getNodeAttribute("thesis:t-high", "confidence")).toBe(1);
		expect(incremental.getNodeAttribute("thesis:t-high", "size")).toBe(28);
		expect(incremental.getNodeAttribute("thesis:t-low", "confidence")).toBe(0);
		expect(incremental.getNodeAttribute("thesis:t-low", "size")).toBe(20);
	});

	it("preserves stable finding labels via findingIndexMap when filtered in buildGraph and mergeGraph", () => {
		const indexMap = new Map<string, number>([
			["f-1", 1],
			["f-2", 2],
			["f-3", 3],
		]);
		const thesisIndexMap = new Map<string, number>([
			["t-high", 1],
			["t-low", 2],
		]);
		const filtered = [findings[2]];
		const g = buildGraph(filtered, [], [theses[1]], colorFn, undefined, indexMap, thesisIndexMap);
		expect(g.getNodeAttribute("f-3", "label")).toBe("3");
		expect(g.getNodeAttribute("thesis:t-low", "label")).toBe("T2");

		mergeGraph(g, [findings[1], findings[2]], [], [theses[1]], colorFn, undefined, indexMap, thesisIndexMap);
		expect(g.getNodeAttribute("f-2", "label")).toBe("2");
		expect(g.getNodeAttribute("f-3", "label")).toBe("3");
		expect(g.getNodeAttribute("thesis:t-low", "label")).toBe("T2");

		// Duplicate (from, to, relationship) pairs keep the higher-strength edge across buildGraph and mergeGraph
		const dupConnections: Connection[] = [
			connections[0],
			{ ...connections[0], id: "c-dup-higher", strength: 0.95, reasoning: "Higher strength duplicate" },
			{ ...connections[0], id: "c-dup-lower", strength: 0.2, reasoning: "Lower strength duplicate" },
		];
		const builtDup = buildGraph(findings, dupConnections, theses, colorFn);
		const mergedDup = buildGraph(findings.slice(0, 1), [], [], colorFn);
		mergeGraph(mergedDup, findings, dupConnections, theses, colorFn);
		expect(builtDup.getEdgeAttribute("f-1->f-2:contradicts", "strength")).toBe(0.95);
		expect(builtDup.getEdgeAttribute("f-1->f-2:contradicts", "reasoning")).toBe("Higher strength duplicate");
		expect(mergedDup.getEdgeAttribute("f-1->f-2:contradicts", "relationship")).toBe(
			builtDup.getEdgeAttribute("f-1->f-2:contradicts", "relationship"),
		);
		expect(mergedDup.getEdgeAttribute("f-1->f-2:contradicts", "strength")).toBe(0.95);
	});

	it("preserves parallel (from -> to) edges with distinct relationships and elevates contradicts", () => {
		const parallelConnections: Connection[] = [
			{
				id: "c-sup",
				from_finding_id: "f-1",
				to_finding_id: "f-2",
				relationship: "supports",
				strength: 0.8,
				reasoning: "Supporting aspect",
				created_by: "financial",
				round: 2,
				created_at: "2026-03-14T17:37:00.000Z",
			},
			{
				id: "c-con",
				from_finding_id: "f-1",
				to_finding_id: "f-2",
				relationship: "contradicts",
				strength: 0.65,
				reasoning: "Contradicting aspect",
				created_by: "legal",
				round: 2,
				created_at: "2026-03-14T17:38:00.000Z",
			},
		];

		const built = buildGraph(findings, parallelConnections, theses, colorFn);
		expect(built.hasEdge("f-1->f-2:supports")).toBe(true);
		expect(built.hasEdge("f-1->f-2:contradicts")).toBe(true);
		expect(built.getEdgeAttribute("f-1->f-2:contradicts", "zIndex")).toBeGreaterThan(
			built.getEdgeAttribute("f-1->f-2:supports", "zIndex"),
		);

		const merged = buildGraph(findings.slice(0, 1), [], [], colorFn);
		mergeGraph(merged, findings, parallelConnections, theses, colorFn);
		expect(merged.hasEdge("f-1->f-2:supports")).toBe(true);
		expect(merged.hasEdge("f-1->f-2:contradicts")).toBe(true);
		expect(merged.getEdgeAttribute("f-1->f-2:contradicts", "zIndex")).toBeGreaterThan(
			merged.getEdgeAttribute("f-1->f-2:supports", "zIndex"),
		);

		// Real stripe-ipo dataset keeps both parallel supports + contradicts edges on ee391f77 -> f84f26dd
		const demoDir = resolve(process.cwd(), "frontend/public/demo-runs");
		const stripe = JSON.parse(readFileSync(resolve(demoDir, "stripe-ipo", "snapshot.json"), "utf8")) as TaskState;
		const stripeMap = buildAgentMap(stripe.agentMeta);
		const stripeGraph = buildGraph(stripe.findings, stripe.connections, stripe.theses, (id) =>
			getAgentColor(id, stripeMap),
		);
		expect(
			stripeGraph.hasEdge("ee391f77-064a-49e5-94ce-1fa4b19386a1->f84f26dd-0a7a-4248-8447-60ab72f311e5:supports"),
		).toBe(true);
		expect(
			stripeGraph.hasEdge("ee391f77-064a-49e5-94ce-1fa4b19386a1->f84f26dd-0a7a-4248-8447-60ab72f311e5:contradicts"),
		).toBe(true);
	});

	it("stores rich connection and evidence edge metadata with relevance and cross-agent weight hierarchy", () => {
		const sameAgentConn: Connection = {
			id: "c-same",
			from_finding_id: "f-1",
			to_finding_id: "f-1b",
			relationship: "supports",
			strength: 0.8,
			reasoning: "Same-agent support",
			created_by: "financial",
			round: 1,
			created_at: "2026-03-14T17:36:00.000Z",
		};
		const f1b: Finding = { ...findings[0], id: "f-1b" };
		const g = buildGraph([...findings, f1b], [...connections, sameAgentConn], theses, colorFn);

		expect(g.getEdgeAttribute("f-1->f-2:contradicts", "reasoning")).toBe("Conflict");
		expect(g.getEdgeAttribute("f-1->f-2:contradicts", "strength")).toBe(0.7);
		expect(g.getEdgeAttribute("f-1->f-2:contradicts", "createdBy")).toBe("legal");
		expect(g.getEdgeAttribute("f-1->f-2:contradicts", "round")).toBe(2);
		expect(g.getEdgeAttribute("f-1->f-2:contradicts", "isCrossAgent")).toBe(true);

		expect(g.getEdgeAttribute("f-3->f-1:supports", "size")).toBeGreaterThan(
			g.getEdgeAttribute("f-1->f-1b:supports", "size"),
		);
		expect(g.getEdgeAttribute("f-1->f-2:contradicts", "size")).toBe(2.2);
		expect(g.getEdgeAttribute("f-3->f-1:supports", "size")).toBe(1.5);
		expect(g.getEdgeAttribute("f-1->f-1b:supports", "size")).toBe(1.15);

		expect(g.getEdgeAttribute("evidence:f-1->thesis:t-high", "isEvidenceEdge")).toBe(true);
		expect(g.getEdgeAttribute("evidence:f-1->thesis:t-high", "relevance")).toBe("primary");
		expect(g.getEdgeAttribute("evidence:f-2->thesis:t-high", "relevance")).toBe("supporting");
		expect(g.getEdgeAttribute("evidence:f-3->thesis:t-high", "relevance")).toBe("contextual");
		expect(g.getEdgeAttribute("evidence:f-1->thesis:t-high", "size")).toBeGreaterThan(
			g.getEdgeAttribute("evidence:f-2->thesis:t-high", "size"),
		);
		expect(g.getEdgeAttribute("evidence:f-2->thesis:t-high", "size")).toBeGreaterThan(
			g.getEdgeAttribute("evidence:f-3->thesis:t-high", "size"),
		);
		expect(g.getEdgeAttribute("evidence:f-3->thesis:t-high", "size")).toBeGreaterThanOrEqual(1.0);
	});

	it("honors pinnedPositions without drift in buildGraph and mergeGraph", () => {
		const pinned = computePinnedPositions(findings, connections, theses, colorFn);

		const replayGraph = buildGraph(findings.slice(0, 1), [], [], colorFn, pinned);
		expect(replayGraph.getNodeAttribute("f-1", "x")).toBe(pinned.get("f-1")?.x);
		expect(replayGraph.getNodeAttribute("f-1", "y")).toBe(pinned.get("f-1")?.y);

		mergeGraph(replayGraph, findings, connections, theses, colorFn, pinned);
		for (const [id, pos] of pinned) {
			expect(replayGraph.getNodeAttribute(id, "x")).toBe(pos.x);
			expect(replayGraph.getNodeAttribute(id, "y")).toBe(pos.y);
		}

		const extraFinding: Finding = {
			id: "f-extra",
			agent_id: "financial",
			round: 3,
			category: "extra",
			title: "Extra unpinned replay finding",
			description: "Arrives during replay outside snapshot pinned map",
			confidence: 0.7,
			tags: [],
			references: [],
			parent_finding_id: null,
			created_at: "2026-03-14T17:42:00.000Z",
		};
		mergeGraph(replayGraph, [...findings, extraFinding], connections, theses, colorFn, pinned);
		expect(replayGraph.hasNode("f-extra")).toBe(true);
		for (const [id, pos] of pinned) {
			expect(replayGraph.getNodeAttribute(id, "x")).toBe(pos.x);
			expect(replayGraph.getNodeAttribute(id, "y")).toBe(pos.y);
		}
	});

	it("guarantees zero pairwise node overlaps on desktop (800x700) and mobile (360x440) across all 3 real demo runs", () => {
		const slugs = ["openai-acquisition", "spacex-investment", "stripe-ipo"] as const;
		const demoDir = resolve(process.cwd(), "frontend/public/demo-runs");

		for (const slug of slugs) {
			const snapshot = JSON.parse(readFileSync(resolve(demoDir, slug, "snapshot.json"), "utf8")) as TaskState;
			const agentMap = buildAgentMap(snapshot.agentMeta);
			const graph = buildGraph(snapshot.findings, snapshot.connections, snapshot.theses, (id) =>
				getAgentColor(id, agentMap),
			);

			expect(countViewportOverlaps(graph, 800, 700)).toBe(0);
			expect(countViewportOverlaps(graph, 360, 440)).toBe(0);
		}
	});

	it("caches deterministic ForceAtlas2 layouts with bit-identical coordinates and bounded LRU eviction", () => {
		clearLayoutCache();
		const fa2Spy = vi.spyOn(forceAtlas2, "assign");

		try {
			const g1 = buildGraph(findings, connections, theses, colorFn);
			expect(fa2Spy).toHaveBeenCalledTimes(1);

			// Cache hit skips ForceAtlas2 even when display labels, index maps, or agentColorFn differ
			const customFindingIndex = new Map<string, number>([
				["f-1", 10],
				["f-2", 20],
				["f-3", 30],
			]);
			const customThesisIndex = new Map<string, number>([
				["t-high", 9],
				["t-low", 10],
			]);
			const g2 = buildGraph(
				findings,
				connections,
				theses,
				() => "#ffffff",
				undefined,
				customFindingIndex,
				customThesisIndex,
			);
			expect(fa2Spy).toHaveBeenCalledTimes(1);
			expect(g2.getNodeAttribute("f-1", "label")).toBe("10");
			expect(g2.getNodeAttribute("thesis:t-high", "label")).toBe("T9");
			g1.forEachNode((id, attrs) => {
				expect(Object.is(g2.getNodeAttribute(id, "x"), attrs.x)).toBe(true);
				expect(Object.is(g2.getNodeAttribute(id, "y"), attrs.y)).toBe(true);
			});

			// computePinnedPositions reuses the cached layout with zero extra FA2 passes
			const pinned = computePinnedPositions(findings, connections, theses, colorFn);
			expect(fa2Spy).toHaveBeenCalledTimes(1);
			g1.forEachNode((id, attrs) => {
				expect(Object.is(pinned.get(id)?.x, attrs.x)).toBe(true);
				expect(Object.is(pinned.get(id)?.y, attrs.y)).toBe(true);
			});

			// Changing node size (confidence) or edge weight invalidates the cache key
			const resizedFindings = findings.map((f, idx) => (idx === 0 ? { ...f, confidence: 0.25 } : f));
			buildGraph(resizedFindings, connections, theses, colorFn);
			expect(fa2Spy).toHaveBeenCalledTimes(2);

			const reweightedConns = connections.map((c, idx) => (idx === 1 ? { ...c, strength: 0.25 } : c));
			buildGraph(findings, reweightedConns, theses, colorFn);
			expect(fa2Spy).toHaveBeenCalledTimes(3);

			// Bounded cache (max 8 entries) evicts the least-recently-used entry when a 9th distinct graph is built
			clearLayoutCache();
			fa2Spy.mockClear();

			const distinctSets = Array.from({ length: 9 }, (_, i) => [
				{ ...findings[0], id: `cache-f-${i}-a` },
				{ ...findings[1], id: `cache-f-${i}-b` },
			]);
			for (let i = 0; i < 8; i++) {
				buildGraph(distinctSets[i], [], [], colorFn);
			}
			expect(fa2Spy).toHaveBeenCalledTimes(8);

			// Touch entry 0 so entry 1 becomes LRU, then insert entry 8 to evict entry 1
			buildGraph(distinctSets[0], [], [], colorFn);
			expect(fa2Spy).toHaveBeenCalledTimes(8);

			buildGraph(distinctSets[8], [], [], colorFn);
			expect(fa2Spy).toHaveBeenCalledTimes(9);

			// Entry 0 and entry 8 stay cached; entry 1 was evicted and recomputes
			buildGraph(distinctSets[0], [], [], colorFn);
			buildGraph(distinctSets[8], [], [], colorFn);
			expect(fa2Spy).toHaveBeenCalledTimes(9);

			buildGraph(distinctSets[1], [], [], colorFn);
			expect(fa2Spy).toHaveBeenCalledTimes(10);
		} finally {
			fa2Spy.mockRestore();
			clearLayoutCache();
		}
	});

	it("skips redundant mergeNodeAttributes and mergeEdgeAttributes calls for unchanged attributes in mergeGraph", () => {
		const pinned = computePinnedPositions(findings, connections, theses, colorFn);
		const graph = buildGraph(findings, connections, theses, colorFn, pinned);

		const mergeNodeSpy = vi.spyOn(graph, "mergeNodeAttributes");
		const mergeEdgeSpy = vi.spyOn(graph, "mergeEdgeAttributes");

		// Merging identical data triggers zero node or edge attribute mutations
		mergeGraph(graph, findings, connections, theses, colorFn, pinned);
		expect(mergeNodeSpy).not.toHaveBeenCalled();
		expect(mergeEdgeSpy).not.toHaveBeenCalled();

		// Adding one new finding still leaves existing nodes and edges untouched
		const newFinding: Finding = {
			...findings[0],
			id: "f-4",
			title: "Finding 4",
		};
		mergeGraph(graph, [...findings, newFinding], connections, theses, colorFn, pinned);
		expect(mergeNodeSpy).not.toHaveBeenCalled();
		expect(mergeEdgeSpy).not.toHaveBeenCalled();

		// Modifying one finding title and one connection strength merges only those exact changed keys
		const updatedFindings = findings.map((f) => (f.id === "f-1" ? { ...f, title: "Updated Finding 1" } : f));
		const updatedConnections = connections.map((c) => (c.id === "c-2" ? { ...c, strength: 0.4 } : c));
		mergeGraph(graph, updatedFindings, updatedConnections, theses, colorFn, pinned);
		expect(mergeNodeSpy).toHaveBeenCalledTimes(1);
		expect(mergeNodeSpy).toHaveBeenCalledWith("f-1", { fullTitle: "Updated Finding 1" });
		expect(mergeEdgeSpy).toHaveBeenCalledTimes(1);
		expect(mergeEdgeSpy).toHaveBeenCalledWith("f-3->f-1:supports", {
			strength: 0.4,
			weight: 0.4 * 0.6,
		});
	});

	it("handles duplicate finding/thesis IDs, non-finite pinnedPositions, and missing optional arrays without throwing", () => {
		const partialFinding = {
			...findings[0],
			id: "f-dup",
			references: undefined as unknown as Finding["references"],
			tags: undefined as unknown as Finding["tags"],
		};
		const dupFindings = [partialFinding, { ...partialFinding, title: "Updated Dup Finding" }, findings[1]];
		const partialThesis = {
			...theses[0],
			id: "t-dup",
			evidence: undefined as unknown as InvestmentThesis["evidence"],
			votes: undefined as unknown as InvestmentThesis["votes"],
		};
		const dupTheses = [partialThesis, { ...partialThesis, title: "Updated Dup Thesis" }];

		const poisonedPinned = new Map<string, { x: number; y: number }>([
			["f-dup", { x: Number.NaN, y: 100 }],
			["f-2", { x: 250, y: -150 }],
			["thesis:t-dup", { x: Number.POSITIVE_INFINITY, y: Number.NEGATIVE_INFINITY }],
		]);

		const built = buildGraph(dupFindings, [], dupTheses, colorFn, poisonedPinned);
		expect(built.order).toBe(3);
		expect(built.getNodeAttribute("f-dup", "fullTitle")).toBe("Updated Dup Finding");
		expect(built.getNodeAttribute("f-dup", "refCount")).toBe(0);
		expect(built.getNodeAttribute("f-dup", "tags")).toEqual([]);
		expect(built.getNodeAttribute("thesis:t-dup", "fullTitle")).toBe("Updated Dup Thesis");
		expect(built.getNodeAttribute("thesis:t-dup", "evidenceCount")).toBe(0);
		expect(built.getNodeAttribute("thesis:t-dup", "voteCount")).toBe(0);
		expect(built.getNodeAttribute("f-2", "x")).toBe(250);
		expect(built.getNodeAttribute("f-2", "y")).toBe(-150);
		built.forEachNode((_id, attrs) => {
			expect(Number.isFinite(attrs.x)).toBe(true);
			expect(Number.isFinite(attrs.y)).toBe(true);
		});

		const merged = buildGraph([], [], [], colorFn);
		expect(() => mergeGraph(merged, dupFindings, [], dupTheses, colorFn, poisonedPinned)).not.toThrow();
		expect(merged.order).toBe(3);
		expect(merged.getNodeAttribute("f-2", "x")).toBe(250);
		expect(merged.getNodeAttribute("f-2", "y")).toBe(-150);
		merged.forEachNode((_id, attrs) => {
			expect(Number.isFinite(attrs.x)).toBe(true);
			expect(Number.isFinite(attrs.y)).toBe(true);
		});
	});
});
