import Graph from "graphology";
import { describe, expect, it, vi } from "vitest";
import { adaptAgentColorForTheme, getAgentColor } from "../../lib/agents";
import { getRelationshipColors, RELATIONSHIP_COLORS, RELATIONSHIP_COLORS_LIGHT } from "../../lib/constants";
import type { Connection, Finding, InvestmentThesis } from "../../lib/types";
import { buildGraph } from "./graphBuilder";
import { restyleGraphForTheme } from "./graphMerge";
import { getGraphAgentColor, getGraphThemePalette } from "./graphTheme";
import { createEdgeReducer, createNodeReducer } from "./highlightReducers";
import { drawBadgePill, drawLabel } from "./labelRenderer";

function hexLuminance(hex: string): number {
	const r = Number.parseInt(hex.slice(1, 3), 16);
	const g = Number.parseInt(hex.slice(3, 5), 16);
	const b = Number.parseInt(hex.slice(5, 7), 16);
	const toLinear = (c: number) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function hexContrastRatio(hexA: string, hexB: string): number {
	const lumA = hexLuminance(hexA);
	const lumB = hexLuminance(hexB);
	return (Math.max(lumA, lumB) + 0.05) / (Math.min(lumA, lumB) + 0.05);
}

function makeCanvasMock() {
	const fillStyles: string[] = [];
	const strokeStyles: string[] = [];
	const fillTextCalls: Array<{ text: string; fillStyle: string }> = [];
	const strokeTextCalls: Array<{ text: string; strokeStyle: string }> = [];

	const ctx = {
		canvas: { width: 1600, height: 1000, clientWidth: 800, clientHeight: 500 },
		font: "",
		textAlign: "left",
		textBaseline: "alphabetic",
		strokeStyle: "",
		fillStyle: "",
		lineWidth: 1,
		lineJoin: "miter",
		save: vi.fn(),
		restore: vi.fn(),
		beginPath: vi.fn(),
		closePath: vi.fn(),
		moveTo: vi.fn(),
		lineTo: vi.fn(),
		quadraticCurveTo: vi.fn(),
		fill: vi.fn(() => fillStyles.push(ctx.fillStyle)),
		stroke: vi.fn(() => strokeStyles.push(ctx.strokeStyle)),
		measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
		strokeText: vi.fn((text: string) => strokeTextCalls.push({ text, strokeStyle: ctx.strokeStyle })),
		fillText: vi.fn((text: string) => fillTextCalls.push({ text, fillStyle: ctx.fillStyle })),
	};

	return {
		ctx: ctx as unknown as CanvasRenderingContext2D,
		fillStyles,
		strokeStyles,
		fillTextCalls,
		strokeTextCalls,
	};
}

describe("theme-aware graph color helpers", () => {
	it("provides distinct light and dark graph palettes with high-contrast label, badge, and stage colors", () => {
		const dark = getGraphThemePalette("dark");
		const light = getGraphThemePalette("light");

		expect(dark.stageBg).toBe("#0b0b0f");
		expect(light.stageBg).toBe("#f6f5f1");

		expect(dark.nodeLabel.fill).toBe("#ffffff");
		expect(light.nodeLabel.fill).toBe("#141413");
		expect(light.nodeLabel.halo).toContain("246, 245, 241");
		expect(dark.nodeLabel.halo).toContain("8, 9, 14");

		expect(light.badge.text).toBe("#141413");
		expect(light.badge.fill).toContain("255, 255, 255");
		expect(dark.badge.text).not.toBe("#141413");

		expect(light.dimmedNode).toBe("#dedbd2");
		expect(dark.dimmedNode).toBe("#16161e");

		expect(getRelationshipColors("dark")).toEqual(RELATIONSHIP_COLORS);
		expect(getRelationshipColors("light")).toEqual(RELATIONSHIP_COLORS_LIGHT);
	});

	it("adapts built-in and light custom agent colors for WCAG AA >= 4.5:1 on #f1efe9 while preserving dark colors", () => {
		expect(getAgentColor("financial", undefined, "dark")).toBe("#c084fc");
		expect(getAgentColor("financial", undefined, "light")).toBe("#7c3aed");
		expect(getAgentColor("operational", undefined, "light")).toBe("#0e7490");
		expect(getAgentColor("legal", undefined, "light")).toBe("#9a3412");
		expect(getAgentColor("market", undefined, "light")).toBe("#166534");
		expect(getAgentColor("management", undefined, "light")).toBe("#be185d");

		// All built-in light agent ink colors clear >= 4.5:1 on bg-surface (#f1efe9)
		for (const agentId of ["financial", "operational", "legal", "market", "management"]) {
			expect(hexContrastRatio(getAgentColor(agentId, undefined, "light"), "#f1efe9")).toBeGreaterThanOrEqual(4.5);
		}

		// Arbitrary bright custom colors scale dynamically until contrast on #f1efe9 reaches >= 4.5:1
		for (const customHex of ["#d8f3dc", "#ffff00", "#ffffff", "#fef08a", "#99f6e4"]) {
			expect(adaptAgentColorForTheme(customHex, "dark")).toBe(customHex);
			const adapted = adaptAgentColorForTheme(customHex, "light");
			expect(adapted).toMatch(/^#[0-9a-f]{6}$/);
			expect(hexContrastRatio(adapted, "#f1efe9")).toBeGreaterThanOrEqual(4.5);
		}

		// Graph node colors in light mode clear >= 3.0:1 fill contrast against #f6f5f1
		const lightPalette = getGraphThemePalette("light");
		expect(getGraphAgentColor("financial", undefined, "dark")).toBe("#c084fc");
		expect(getGraphAgentColor("financial", undefined, "light")).toBe("#8b5cf6");
		expect(getGraphAgentColor("operational", undefined, "light")).toBe("#0891b2");
		expect(getGraphAgentColor("legal", undefined, "light")).toBe("#ea580c");
		expect(getGraphAgentColor("market", undefined, "light")).toBe("#159947");
		expect(getGraphAgentColor("management", undefined, "light")).toBe("#db2777");

		for (const agentId of ["financial", "operational", "legal", "market", "management"]) {
			expect(
				hexContrastRatio(getGraphAgentColor(agentId, undefined, "light"), lightPalette.stageBg),
			).toBeGreaterThanOrEqual(3.0);
		}
		// Hash-fallback unknown agent colors also satisfy >= 4.5:1 UI contrast and >= 3.0:1 graph contrast in light mode
		for (const fallbackId of [
			"agent_alpha",
			"agent_beta",
			"agent_gamma",
			"agent_delta",
			"agent_epsilon",
			"agent_zeta",
			"agent_eta",
			"agent_theta",
		]) {
			expect(hexContrastRatio(getAgentColor(fallbackId, undefined, "light"), "#f1efe9")).toBeGreaterThanOrEqual(4.5);
			expect(
				hexContrastRatio(getGraphAgentColor(fallbackId, undefined, "light"), lightPalette.stageBg),
			).toBeGreaterThanOrEqual(3.0);
		}
		expect(hexContrastRatio(lightPalette.thesisNode, lightPalette.stageBg)).toBeGreaterThanOrEqual(3.0);
		expect(hexContrastRatio(lightPalette.thesisHighEmergenceNode, lightPalette.stageBg)).toBeGreaterThanOrEqual(3.0);
		for (const relColor of Object.values(RELATIONSHIP_COLORS_LIGHT)) {
			expect(hexContrastRatio(relColor, "#f1efe9")).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("draws dark ink labels, warm-paper halos, and elevated white title badges in light mode", () => {
		const mock = makeCanvasMock();
		drawLabel(
			mock.ctx,
			{
				label: "T1",
				x: 240,
				y: 180,
				size: 24,
				nodeType: "thesis",
				showTitleBadge: true,
				fullTitle: "Enterprise expansion accelerates",
				badgePlacement: "below",
			},
			{ labelSize: 12, labelFont: "monospace", theme: "light" },
		);

		expect(mock.fillTextCalls[0]).toEqual({ text: "T1", fillStyle: "#141413" });
		expect(mock.strokeTextCalls[0].strokeStyle).toBe("rgba(246, 245, 241, 0.94)");

		// Badge pill fill is light white and text is deep charcoal ink (never white text on light)
		expect(mock.fillStyles[0]).toBe("rgba(255, 255, 255, 0.96)");
		expect(mock.strokeStyles[0]).toBe("rgba(20, 20, 19, 0.14)");
		expect(mock.fillTextCalls[1].fillStyle).toBe("#141413");

		// Dimmed soft-cluster node label uses muted dark ink on light canvas
		const dimmedMock = makeCanvasMock();
		drawLabel(
			dimmedMock.ctx,
			{ label: "4", x: 100, y: 100, size: 12, nodeType: "finding", labelDimmed: true },
			{ labelSize: 12, labelFont: "monospace", theme: "light" },
		);
		expect(dimmedMock.fillTextCalls[0].fillStyle).toBe("rgba(20, 20, 19, 0.72)");
		expect(dimmedMock.strokeTextCalls[0].strokeStyle).toBe("rgba(246, 245, 241, 0.84)");

		// Leader stem uses subtle dark ink in light mode
		const stemMock = makeCanvasMock();
		drawBadgePill(
			stemMock.ctx,
			{
				text: "Stem badge",
				font: '500 10.5px "Geist", sans-serif',
				fontSize: 10.5,
				placement: "below",
				pillX: 100,
				pillY: 160,
				pillW: 80,
				pillH: 19,
				strokeX: 100.5,
				strokeY: 160.5,
				strokeW: 79,
				strokeH: 18,
				textX: 140,
				textY: 169.5,
			},
			{ anchorX: 140, anchorY: 100, anchorRadius: 12 },
			"light",
		);
		expect(stemMock.strokeStyles[0]).toBe("rgba(20, 20, 19, 0.28)");
	});

	it("uses theme-matched dimmed node and contradiction edge colors in highlight reducers", () => {
		const graph = new Graph();
		graph.addNode("f-1", { size: 14, color: "#9b6df8", label: "1", nodeType: "finding" });
		graph.addNode("f-2", { size: 13, color: "#f97316", label: "2", nodeType: "finding" });
		graph.addEdgeWithKey("e-contra", "f-1", "f-2", {
			size: 2.2,
			color: "rgba(220,38,38,0.9)",
			isContradicts: true,
			isCrossAgent: true,
			isEvidenceEdge: false,
		});

		const neighbors = new Map<string, Set<string>>([
			["f-1", new Set(["f-2"])],
			["f-2", new Set(["f-1"])],
		]);
		const emptyTheses = new Map<string, Set<string>>();

		const lightNodes = createNodeReducer(null, neighbors, emptyTheses, false, new Set(["f-1"]), null, "light");
		expect(lightNodes("f-2", graph.getNodeAttributes("f-2")).color).toBe("#dedbd2");

		const darkNodes = createNodeReducer(null, neighbors, emptyTheses, false, new Set(["f-1"]), null, "dark");
		expect(darkNodes("f-2", graph.getNodeAttributes("f-2")).color).toBe("#16161e");

		const lightEdges = createEdgeReducer(null, graph, emptyTheses, null, null, "light");
		expect(lightEdges("e-contra", graph.getEdgeAttributes("e-contra")).color).toBe("rgba(185,28,28,0.88)");

		const lightHoverEdges = createEdgeReducer("f-1", graph, emptyTheses, null, null, "light");
		expect(lightHoverEdges("e-contra", graph.getEdgeAttributes("e-contra")).color).toBe(
			RELATIONSHIP_COLORS_LIGHT.contradicts,
		);
	});

	it("restyles all graph node and edge colors on theme switch while keeping exact coordinates intact", () => {
		const findings: Finding[] = [
			{
				id: "f-1",
				agent_id: "financial",
				round: 1,
				category: "revenue",
				title: "Revenue acceleration",
				description: "Strong ARR growth",
				confidence: 0.85,
				tags: [],
				references: [],
				parent_finding_id: null,
				created_at: "2026-01-01T00:00:00Z",
			},
			{
				id: "f-2",
				agent_id: "legal",
				round: 1,
				category: "risk",
				title: "Antitrust scrutiny",
				description: "Pending inquiry",
				confidence: 0.78,
				tags: [],
				references: [],
				parent_finding_id: null,
				created_at: "2026-01-01T00:01:00Z",
			},
			{
				id: "f-3",
				agent_id: "market",
				round: 2,
				category: "competition",
				title: "Enterprise retention",
				description: "Net dollar retention stays above 120%",
				confidence: 0.82,
				tags: [],
				references: [],
				parent_finding_id: null,
				created_at: "2026-01-01T00:02:00Z",
			},
		];
		const connections: Connection[] = [
			{
				id: "c-1",
				from_finding_id: "f-2",
				to_finding_id: "f-1",
				relationship: "contradicts",
				strength: 0.88,
				reasoning: "Legal overhang could slow enterprise expansion",
				created_by: "legal",
				round: 2,
				created_at: "2026-01-01T00:03:00Z",
			},
		];
		const theses: InvestmentThesis[] = [
			{
				id: "th-1",
				title: "Durable enterprise growth outweighs legal overhang",
				thesis: "Synthesized cross-agent thesis",
				confidence: 0.84,
				status: "validated",
				created_by: "financial",
				evidence: [
					{ finding_id: "f-1", relevance: "primary", reasoning: "Core revenue anchor" },
					{ finding_id: "f-2", relevance: "supporting", reasoning: "Key risk" },
					{ finding_id: "f-3", relevance: "contextual", reasoning: "Retention check" },
				],
				connections_used: ["c-1"],
				market_size: null,
				timing: null,
				risks: [],
				votes: [],
				created_at: "2026-01-01T00:04:00Z",
			},
		];

		const graph = buildGraph(
			findings,
			connections,
			theses,
			(id) => getGraphAgentColor(id, undefined, "dark"),
			undefined,
			undefined,
			undefined,
			"dark",
		);

		const coordsBefore = new Map<string, { x: number; y: number }>();
		graph.forEachNode((id, attrs) => coordsBefore.set(id, { x: attrs.x, y: attrs.y }));

		expect(graph.getNodeAttribute("f-1", "color")).toBe("#c084fc");
		expect(graph.getNodeAttribute("thesis:th-1", "color")).toBe("#f59e0b");

		// Switch live graph to light mode
		restyleGraphForTheme(graph, (id) => getGraphAgentColor(id, undefined, "light"), "light");

		expect(graph.getNodeAttribute("f-1", "color")).toBe("#8b5cf6");
		expect(graph.getNodeAttribute("f-2", "color")).toBe("#ea580c");
		expect(graph.getNodeAttribute("thesis:th-1", "color")).toBe("#b45309");
		expect(graph.getEdgeAttribute("f-2->f-1:contradicts", "color")).toBe("rgba(185,28,28,0.9)");
		expect(graph.getEdgeAttribute("evidence:f-1->thesis:th-1", "color")).toBe("rgba(139,92,246,0.72)");

		// Exact node coordinates remain untouched
		graph.forEachNode((id, attrs) => {
			expect({ x: attrs.x, y: attrs.y }).toEqual(coordsBefore.get(id));
		});
	});
});
