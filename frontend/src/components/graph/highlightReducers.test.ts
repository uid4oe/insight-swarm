import Graph from "graphology";
import { describe, expect, it } from "vitest";
import { RELATIONSHIP_COLORS } from "../../lib/constants";
import { createEdgeReducer, createNodeReducer } from "./highlightReducers";

function makeFixture() {
	const graph = new Graph();
	graph.addNode("f-1", { size: 14, color: "#c084fc", label: "1", fullTitle: "Revenue Surge", nodeType: "finding" });
	graph.addNode("f-2", { size: 13, color: "#fb923c", label: "2", fullTitle: "Copyright Lawsuit", nodeType: "finding" });
	graph.addNode("f-3", { size: 12, color: "#4ade80", label: "3", fullTitle: "Enterprise GTM", nodeType: "finding" });
	graph.addNode("f-out", { size: 11, color: "#22d3ee", label: "4", fullTitle: "Unrelated Node", nodeType: "finding" });
	graph.addNode("thesis:th-1", {
		size: 26,
		color: "#f59e0b",
		label: "T1",
		fullTitle: "Core Thesis",
		nodeType: "thesis",
	});

	graph.addEdgeWithKey("e-contra", "f-2", "f-1", {
		size: 1.8,
		color: "rgba(248,113,113,0.78)",
		isContradicts: true,
		isCrossAgent: true,
		isEvidenceEdge: false,
	});
	graph.addEdgeWithKey("e-same", "f-1", "f-3", {
		size: 0.75,
		color: "rgba(74,222,128,0.32)",
		isContradicts: false,
		isCrossAgent: false,
		isEvidenceEdge: false,
	});
	graph.addEdgeWithKey("e-ev-1", "f-1", "thesis:th-1", {
		size: 1.45,
		color: "rgba(192,132,252,0.55)",
		isContradicts: false,
		isCrossAgent: false,
		isEvidenceEdge: true,
	});
	graph.addEdgeWithKey("e-ev-2", "f-2", "thesis:th-1", {
		size: 1.0,
		color: "rgba(251,146,60,0.42)",
		isContradicts: false,
		isCrossAgent: false,
		isEvidenceEdge: true,
	});
	graph.addEdgeWithKey("e-ev-3", "f-3", "thesis:th-1", {
		size: 1.0,
		color: "rgba(74,222,128,0.42)",
		isContradicts: false,
		isCrossAgent: false,
		isEvidenceEdge: true,
	});
	graph.addEdgeWithKey("e-out", "f-out", "f-1", {
		size: 1.1,
		color: "rgba(74,222,128,0.5)",
		isContradicts: false,
		isCrossAgent: true,
		isEvidenceEdge: false,
	});

	const neighbors = new Map<string, Set<string>>([
		["f-1", new Set(["f-2", "f-3", "thesis:th-1", "f-out"])],
		["f-2", new Set(["f-1", "thesis:th-1"])],
		["f-3", new Set(["f-1", "thesis:th-1"])],
		["f-out", new Set(["f-1"])],
		["thesis:th-1", new Set(["f-1", "f-2", "f-3"])],
	]);

	const thesisEvidenceSets = new Map<string, Set<string>>([["thesis:th-1", new Set(["f-1", "f-2", "f-3"])]]);

	return { graph, neighbors, thesisEvidenceSets };
}

describe("highlightReducers", () => {
	it("emphasizes contradicts and cross-agent edges even in the default resting state", () => {
		const { graph, thesisEvidenceSets } = makeFixture();
		const edgeReducer = createEdgeReducer(null, graph, thesisEvidenceSets, null);

		const contra = edgeReducer("e-contra", graph.getEdgeAttributes("e-contra"));
		const cross = edgeReducer("e-out", graph.getEdgeAttributes("e-out"));
		const same = edgeReducer("e-same", graph.getEdgeAttributes("e-same"));

		expect(contra.zIndex).toBe(2);
		expect(contra.size).toBeGreaterThanOrEqual(2.2);
		expect(contra.size).toBeGreaterThan(cross.size);
		expect(cross.zIndex).toBe(1);
		expect(cross.size).toBeGreaterThanOrEqual(1.5);
		expect(same.zIndex).toBe(0);
	});

	it("returns resting edge data without cloning when already normalized and uses precomputed contradicts color", () => {
		const { graph, thesisEvidenceSets } = makeFixture();
		const edgeReducer = createEdgeReducer(null, graph, thesisEvidenceSets, null);

		const restingBase = {
			size: 1.15,
			color: "rgba(74,222,128,0.44)",
			isContradicts: false,
			isCrossAgent: false,
			isEvidenceEdge: false,
			zIndex: 0,
		};
		expect(edgeReducer("e-same", restingBase)).toBe(restingBase);

		const restingCross = {
			size: 1.5,
			color: "rgba(74,222,128,0.62)",
			isContradicts: false,
			isCrossAgent: true,
			isEvidenceEdge: false,
			zIndex: 1,
		};
		expect(edgeReducer("e-out", restingCross)).toBe(restingCross);

		const restingContra = {
			size: 2.2,
			color: "rgba(248,113,113,0.85)",
			isContradicts: true,
			isCrossAgent: true,
			isEvidenceEdge: false,
			zIndex: 2,
		};
		expect(edgeReducer("e-contra", restingContra)).toBe(restingContra);

		const elevatedSame = { ...restingBase, zIndex: 3 };
		const normalizedSame = edgeReducer("e-same", elevatedSame);
		expect(normalizedSame).not.toBe(elevatedSame);
		expect(normalizedSame.zIndex).toBe(0);
	});

	it("shows title badges for persistent thesis focus and search matches while deferring plain hover to NodeTooltip", () => {
		const { graph, neighbors, thesisEvidenceSets } = makeFixture();

		// Persistent thesis focus without inner hover
		const persistentReducer = createNodeReducer("thesis:th-1", neighbors, thesisEvidenceSets, true, null);
		expect(persistentReducer("thesis:th-1", graph.getNodeAttributes("thesis:th-1")).showTitleBadge).toBe(true);
		expect(persistentReducer("f-1", graph.getNodeAttributes("f-1")).showTitleBadge).toBe(true);
		expect(persistentReducer("f-out", graph.getNodeAttributes("f-out")).hidden).toBe(true);

		// Search match mode
		const searchReducer = createNodeReducer(null, neighbors, thesisEvidenceSets, false, new Set(["f-2"]));
		expect(searchReducer("f-2", graph.getNodeAttributes("f-2")).showTitleBadge).toBe(true);
		expect(searchReducer("f-1", graph.getNodeAttributes("f-1")).showTitleBadge).toBe(false);

		// Plain single-node finding hover defers title display to NodeTooltip
		const hoverReducer = createNodeReducer("f-1", neighbors, thesisEvidenceSets, false, null);
		expect(hoverReducer("f-1", graph.getNodeAttributes("f-1")).showTitleBadge).toBe(false);
		expect(hoverReducer("f-2", graph.getNodeAttributes("f-2")).showTitleBadge).toBe(false);

		// Non-persistent thesis hover also avoids duplicate badge clutter
		const thesisHoverReducer = createNodeReducer("thesis:th-1", neighbors, thesisEvidenceSets, false, null);
		expect(thesisHoverReducer("thesis:th-1", graph.getNodeAttributes("thesis:th-1")).showTitleBadge).toBe(false);
		expect(thesisHoverReducer("f-1", graph.getNodeAttributes("f-1")).showTitleBadge).toBe(false);
	});

	it("traces innerHoverNode evidence chains inside persistent thesis focus while keeping cluster softly visible", () => {
		const { graph, neighbors, thesisEvidenceSets } = makeFixture();

		// Hovering f-2 inside persistent thesis:th-1 focus
		const nodeReducer = createNodeReducer("thesis:th-1", neighbors, thesisEvidenceSets, true, null, "f-2");
		const edgeReducer = createEdgeReducer("thesis:th-1", graph, thesisEvidenceSets, null, "f-2");

		// f-2 is inner-hovered: highest zIndex + title badge + enlarged
		const rF2 = nodeReducer("f-2", graph.getNodeAttributes("f-2"));
		expect(rF2.zIndex).toBe(3);
		expect(rF2.showTitleBadge).toBe(true);
		expect(rF2.labelDimmed).toBeFalsy();
		expect(rF2.size).toBeGreaterThan(13);

		// f-1 is directly connected to f-2 inside the evidence cluster: highlighted + badge
		const rF1 = nodeReducer("f-1", graph.getNodeAttributes("f-1"));
		expect(rF1.zIndex).toBe(2);
		expect(rF1.showTitleBadge).toBe(true);
		expect(rF1.labelDimmed).toBeFalsy();

		// thesis:th-1 stays visible as cluster anchor
		const rThesis = nodeReducer("thesis:th-1", graph.getNodeAttributes("thesis:th-1"));
		expect(rThesis.hidden).toBeUndefined();
		expect(rThesis.showTitleBadge).toBe(true);
		expect(rThesis.labelDimmed).toBeFalsy();

		// f-3 is in the thesis evidence cluster but NOT directly connected to f-2: softly visible (not hidden)
		const rF3 = nodeReducer("f-3", graph.getNodeAttributes("f-3"));
		expect(rF3.hidden).toBeUndefined();
		expect(rF3.zIndex).toBe(1);
		expect(rF3.showTitleBadge).toBe(false);
		expect(rF3.labelDimmed).toBe(true);
		expect(rF3.color).toContain("rgba(");

		// f-out is outside the thesis cluster: still hidden
		expect(nodeReducer("f-out", graph.getNodeAttributes("f-out")).hidden).toBe(true);

		// Contradiction edge touching f-2 pops in bright red with highest zIndex
		const eContra = edgeReducer("e-contra", graph.getEdgeAttributes("e-contra"));
		expect(eContra.color).toBe(RELATIONSHIP_COLORS.contradicts);
		expect(eContra.zIndex).toBe(3);
		expect(eContra.size).toBeGreaterThanOrEqual(3.2);

		// Evidence edge from f-2 -> thesis is highlighted
		const eEv2 = edgeReducer("e-ev-2", graph.getEdgeAttributes("e-ev-2"));
		expect(eEv2.zIndex).toBe(2);

		// Other cluster edges not touching f-2 are softly dimmed (not hidden)
		const eSame = edgeReducer("e-same", graph.getEdgeAttributes("e-same"));
		expect(eSame.hidden).toBeUndefined();
		expect(eSame.zIndex).toBe(0);

		// Edge outside cluster is hidden
		expect(edgeReducer("e-out", graph.getEdgeAttributes("e-out")).hidden).toBe(true);
	});

	it("highlights matched nodes and edges while dimming unmatched nodes, and dims all nodes on empty searchMatchIds", () => {
		const { graph, neighbors, thesisEvidenceSets } = makeFixture();

		const matchNodes = createNodeReducer(null, neighbors, thesisEvidenceSets, false, new Set(["f-2"]));
		const matchEdges = createEdgeReducer(null, graph, thesisEvidenceSets, new Set(["f-2"]));

		const rF2 = matchNodes("f-2", graph.getNodeAttributes("f-2"));
		expect(rF2.color).toBe("#fb923c");
		expect(rF2.zIndex).toBe(2);
		expect(rF2.forceLabel).toBe(true);
		expect(rF2.showTitleBadge).toBe(true);
		expect(rF2.size).toBeCloseTo(13 * 1.25);

		const rF1 = matchNodes("f-1", graph.getNodeAttributes("f-1"));
		expect(rF1.color).toBe("#16161e");
		expect(rF1.label).toBeNull();
		expect(rF1.zIndex).toBe(0);
		expect(rF1.showTitleBadge).toBe(false);
		expect(rF1.size).toBeCloseTo(14 * 0.75);

		// Edges touching f-2 stay visible; unrelated edges are hidden
		const eContra = matchEdges("e-contra", graph.getEdgeAttributes("e-contra"));
		expect(eContra.hidden).toBeUndefined();
		expect(eContra.color).toBe(RELATIONSHIP_COLORS.contradicts);
		expect(eContra.zIndex).toBe(2);

		const eEv2 = matchEdges("e-ev-2", graph.getEdgeAttributes("e-ev-2"));
		expect(eEv2.hidden).toBeUndefined();
		expect(eEv2.zIndex).toBe(1);

		expect(matchEdges("e-same", graph.getEdgeAttributes("e-same")).hidden).toBe(true);
		expect(matchEdges("e-out", graph.getEdgeAttributes("e-out")).hidden).toBe(true);

		// Empty searchMatchIds (size === 0) dims every node and hides every edge
		const emptyNodes = createNodeReducer(null, neighbors, thesisEvidenceSets, false, new Set());
		const emptyEdges = createEdgeReducer(null, graph, thesisEvidenceSets, new Set());

		for (const nodeId of ["f-1", "f-2", "f-3", "f-out", "thesis:th-1"]) {
			const res = emptyNodes(nodeId, graph.getNodeAttributes(nodeId));
			expect(res.color).toBe("#16161e");
			expect(res.label).toBeNull();
			expect(res.zIndex).toBe(0);
			expect(res.showTitleBadge).toBe(false);
		}
		for (const edgeId of ["e-contra", "e-same", "e-ev-1", "e-ev-2", "e-out"]) {
			expect(emptyEdges(edgeId, graph.getEdgeAttributes(edgeId)).hidden).toBe(true);
		}
	});

	it("composes searchMatchIds cleanly with persistent thesis focus and plain node hover", () => {
		const { graph, neighbors, thesisEvidenceSets } = makeFixture();

		// Persistent thesis focus + non-empty search matching f-2 inside the cluster
		const persistentSearchNodes = createNodeReducer(
			"thesis:th-1",
			neighbors,
			thesisEvidenceSets,
			true,
			new Set(["f-2"]),
		);
		const persistentSearchEdges = createEdgeReducer("thesis:th-1", graph, thesisEvidenceSets, new Set(["f-2"]));

		const pF2 = persistentSearchNodes("f-2", graph.getNodeAttributes("f-2"));
		expect(pF2.zIndex).toBe(2);
		expect(pF2.showTitleBadge).toBe(true);
		expect(pF2.labelDimmed).toBeFalsy();
		expect(pF2.size).toBeCloseTo(13 * 1.25);

		// Unmatched cluster members stay softly visible; non-cluster nodes stay hidden
		const pF1 = persistentSearchNodes("f-1", graph.getNodeAttributes("f-1"));
		expect(pF1.hidden).toBeUndefined();
		expect(pF1.labelDimmed).toBe(true);
		expect(pF1.showTitleBadge).toBe(false);
		expect(pF1.color).toContain("rgba(");

		const pThesis = persistentSearchNodes("thesis:th-1", graph.getNodeAttributes("thesis:th-1"));
		expect(pThesis.hidden).toBeUndefined();
		expect(pThesis.labelDimmed).toBe(true);
		expect(pThesis.showTitleBadge).toBe(false);

		expect(persistentSearchNodes("f-out", graph.getNodeAttributes("f-out")).hidden).toBe(true);

		// Cluster edges touching f-2 stay highlighted; other cluster edges softly dim; outside edges stay hidden
		expect(persistentSearchEdges("e-contra", graph.getEdgeAttributes("e-contra")).zIndex).toBe(3);
		expect(persistentSearchEdges("e-same", graph.getEdgeAttributes("e-same")).zIndex).toBe(0);
		expect(persistentSearchEdges("e-out", graph.getEdgeAttributes("e-out")).hidden).toBe(true);

		// Persistent thesis focus + empty search softly dims the entire cluster while keeping outside hidden
		const persistentEmptyNodes = createNodeReducer("thesis:th-1", neighbors, thesisEvidenceSets, true, new Set());
		expect(persistentEmptyNodes("f-2", graph.getNodeAttributes("f-2")).labelDimmed).toBe(true);
		expect(persistentEmptyNodes("thesis:th-1", graph.getNodeAttributes("thesis:th-1")).labelDimmed).toBe(true);
		expect(persistentEmptyNodes("f-out", graph.getNodeAttributes("f-out")).hidden).toBe(true);

		// Plain hover on f-out while searching f-2 preserves f-2 search highlight instead of dimming it out
		const hoverWithSearch = createNodeReducer("f-out", neighbors, thesisEvidenceSets, false, new Set(["f-2"]));
		const hOut = hoverWithSearch("f-out", graph.getNodeAttributes("f-out"));
		expect(hOut.zIndex).toBe(2);
		expect(hOut.showTitleBadge).toBe(false);

		const hF1 = hoverWithSearch("f-1", graph.getNodeAttributes("f-1"));
		expect(hF1.zIndex).toBe(1);
		expect(hF1.showTitleBadge).toBe(false);

		const hF2 = hoverWithSearch("f-2", graph.getNodeAttributes("f-2"));
		expect(hF2.color).toBe("#fb923c");
		expect(hF2.zIndex).toBe(1);
		expect(hF2.showTitleBadge).toBe(true);

		const hF3 = hoverWithSearch("f-3", graph.getNodeAttributes("f-3"));
		expect(hF3.color).toBe("#16161e");
		expect(hF3.label).toBeNull();
	});
});
