import { describe, expect, it } from "vitest";
import { buildAgentMap } from "../../lib/agents";
import type { AgentMeta, Connection, ConnectionRelationship, Finding, InvestmentThesis } from "../../lib/types";
import { computeSearchMatchIds, filterGraphData, resolveEffectiveRound } from "./graphFilters";

const agentMeta: AgentMeta[] = [
	{ id: "financial", label: "FINANCIAL", color: "#c084fc", description: "Financial DD" },
	{ id: "legal", label: "LEGAL & REGULATORY", color: "#fb923c", description: "Legal DD" },
	{ id: "market", label: "MARKET & COMMERCIAL", color: "#4ade80", description: "Market DD" },
];

const findings: Finding[] = [
	{
		id: "f-1",
		agent_id: "financial",
		round: 1,
		category: "valuation",
		title: "Revenue acceleration",
		description: "Strong growth",
		confidence: 0.9,
		tags: ["revenue"],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-14T17:35:00Z",
	},
	{
		id: "f-2",
		agent_id: "legal",
		round: 2,
		category: "litigation",
		title: "Copyright exposure",
		description: "Active lawsuits",
		confidence: 0.8,
		tags: ["copyright"],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-14T17:36:00Z",
	},
	{
		id: "f-3",
		agent_id: "market",
		round: 3,
		category: "competition",
		title: "Isolated market note",
		description: "Standalone observation",
		confidence: 0.7,
		tags: ["competition"],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-14T17:37:00Z",
	},
];

const connections: Connection[] = [
	{
		id: "c-1",
		from_finding_id: "f-2",
		to_finding_id: "f-1",
		relationship: "contradicts",
		strength: 0.85,
		reasoning: "Legal caps revenue",
		created_by: "legal",
		round: 2,
		created_at: "2026-03-14T17:38:00Z",
	},
];

const theses: InvestmentThesis[] = [
	{
		id: "th-1",
		title: "Growth vs Copyright Risk",
		thesis: "Synthesis of financial and legal",
		evidence: [
			{ finding_id: "f-1", reasoning: "Growth", relevance: "primary" },
			{ finding_id: "f-2", reasoning: "Risk", relevance: "supporting" },
		],
		connections_used: ["c-1"],
		confidence: 0.85,
		market_size: null,
		timing: null,
		risks: [],
		votes: [],
		status: "validated",
		created_by: "financial",
		created_at: "2026-03-14T17:40:00Z",
	},
	{
		id: "th-2",
		title: "Market-Only Thesis",
		thesis: "Market focus",
		evidence: [{ finding_id: "f-3", reasoning: "Market", relevance: "primary" }],
		connections_used: [],
		confidence: 0.7,
		market_size: null,
		timing: null,
		risks: [],
		votes: [],
		status: "proposed",
		created_by: "market",
		created_at: "2026-03-14T17:41:00Z",
	},
];

describe("graphFilters", () => {
	it("computes stable unfiltered findingIndexMap, activeAgents, availableRounds, and connectionStats", () => {
		const result = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(["financial"]),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set<ConnectionRelationship>(),
			searchQuery: "",
		});

		expect(result.activeAgents).toEqual(["financial", "legal", "market"]);
		expect(result.availableRounds).toEqual([1, 2, 3]);
		expect(result.findingIndexMap.get("f-1")).toBe(1);
		expect(result.findingIndexMap.get("f-2")).toBe(2);
		expect(result.findingIndexMap.get("f-3")).toBe(3);
		expect(result.visibleFindings.map((f) => f.id)).toEqual(["f-2", "f-3"]);
		expect(result.visibleConnections).toHaveLength(0);
	});

	it("supports exact and cumulative round filtering and drops orphan theses cleanly", () => {
		const exactR1 = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: 1,
			roundMode: "exact",
			activeRelationships: new Set(),
			searchQuery: "",
		});
		expect(exactR1.visibleFindings.map((f) => f.id)).toEqual(["f-1"]);
		expect(exactR1.visibleTheses.map((t) => t.id)).toEqual(["th-1"]);
		expect(exactR1.thesisEvidenceSets.get("thesis:th-1")).toEqual(new Set(["f-1"]));

		const exactR3 = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: 3,
			roundMode: "exact",
			activeRelationships: new Set(),
			searchQuery: "",
		});
		expect(exactR3.visibleFindings.map((f) => f.id)).toEqual(["f-3"]);
		expect(exactR3.visibleTheses.map((t) => t.id)).toEqual(["th-2"]);
		expect(exactR3.thesisIndexMap.get("th-2")).toBe(2);

		const cumR2 = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: 2,
			roundMode: "cumulative",
			activeRelationships: new Set(),
			searchQuery: "",
		});
		expect(cumR2.visibleFindings.map((f) => f.id)).toEqual(["f-1", "f-2"]);
		expect(cumR2.visibleConnections.map((c) => c.id)).toEqual(["c-1"]);
		expect(cumR2.visibleTheses.map((t) => t.id)).toEqual(["th-1"]);
		expect(cumR2.connectionStats).toEqual({
			supports: 0,
			contradicts: 1,
			enables: 0,
			amplifies: 0,
			crossAgent: 1,
			total: 1,
		});
	});

	it("filters by hiddenAgents, activeRelationships, connectedOnly, and searchQuery", () => {
		// Hide market -> th-2 loses its only evidence finding and is dropped
		const hideMarket = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(["market"]),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set<ConnectionRelationship>(["supports"]),
			searchQuery: "",
		});
		expect(hideMarket.visibleTheses.map((t) => t.id)).toEqual(["th-1"]);
		// Stats still reflect contradicts edge before relationship toggle
		expect(hideMarket.connectionStats.contradicts).toBe(1);
		expect(hideMarket.visibleConnections).toHaveLength(0);

		// connectedOnly removes isolated findings not touching visible connections or visible theses
		const isolatedFinding: Finding = { ...findings[2], id: "f-iso" };
		const linkedOnly = filterGraphData({
			findings: [...findings, isolatedFinding],
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: true,
			selectedRound: null,
			activeRelationships: new Set(),
			searchQuery: "",
		});
		expect(linkedOnly.visibleFindings.map((f) => f.id)).toEqual(["f-1", "f-2", "f-3"]);
		expect(linkedOnly.hiddenCount).toBe(1);

		// Search matches by title, index (#2), and thesis title/label
		const byTitle = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set(),
			searchQuery: "copyright",
		});
		expect(byTitle.searchMatchIds).toEqual(new Set(["f-2", "thesis:th-1"]));

		const byIndex = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set(),
			searchQuery: "#2",
		});
		expect(byIndex.searchMatchIds).toEqual(new Set(["f-2"]));
	});

	it("resolves orphaned selectedRound outside availableRounds to null without blanking out the graph", () => {
		expect(resolveEffectiveRound(null, [1, 2, 3])).toBeNull();
		expect(resolveEffectiveRound(2, [1, 2, 3])).toBe(2);
		expect(resolveEffectiveRound(4, [1, 2, 3])).toBeNull();
		expect(resolveEffectiveRound(1, [])).toBeNull();

		// Simulate scrubbing replay backward from Round 4 to Round 1
		const round1OnlyFindings = [findings[0]];
		const exactResult = filterGraphData({
			findings: round1OnlyFindings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: 4,
			roundMode: "exact",
			activeRelationships: new Set(),
			searchQuery: "",
		});
		expect(exactResult.availableRounds).toEqual([1]);
		expect(exactResult.effectiveRound).toBeNull();
		expect(exactResult.visibleFindings.map((f) => f.id)).toEqual(["f-1"]);
		expect(exactResult.visibleTheses).toHaveLength(2);

		const cumulativeResult = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: 99,
			roundMode: "cumulative",
			activeRelationships: new Set(),
			searchQuery: "",
		});
		expect(cumulativeResult.effectiveRound).toBeNull();
		expect(cumulativeResult.visibleFindings.map((f) => f.id)).toEqual(["f-1", "f-2", "f-3"]);
		expect(cumulativeResult.visibleConnections.map((c) => c.id)).toEqual(["c-1"]);
	});

	it("handles all agents hidden, combined activeRelationships + connectedOnly, exact vs cumulative cross-round edges, and search edge cases", () => {
		const allHidden = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(["financial", "legal", "market"]),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set(),
			searchQuery: "revenue",
		});
		expect(allHidden.activeAgents).toEqual(["financial", "legal", "market"]);
		expect(allHidden.availableRounds).toEqual([1, 2, 3]);
		expect(allHidden.visibleFindings).toEqual([]);
		expect(allHidden.visibleConnections).toEqual([]);
		expect(allHidden.visibleTheses).toEqual([]);
		expect(allHidden.connectionStats.total).toBe(0);
		expect(allHidden.searchMatchIds).toEqual(new Set());

		// Combining activeRelationships + connectedOnly without theses drops findings whose only links are filtered out
		const supportsConn: Connection = {
			id: "c-2",
			from_finding_id: "f-3",
			to_finding_id: "f-1",
			relationship: "supports",
			strength: 0.7,
			reasoning: "Market validates growth",
			created_by: "market",
			round: 3,
			created_at: "2026-03-14T17:39:00Z",
		};
		const relPlusLinked = filterGraphData({
			findings,
			connections: [...connections, supportsConn],
			theses: [],
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: true,
			selectedRound: null,
			activeRelationships: new Set<ConnectionRelationship>(["supports"]),
			searchQuery: "",
		});
		expect(relPlusLinked.connectionStats).toEqual({
			supports: 1,
			contradicts: 1,
			enables: 0,
			amplifies: 0,
			crossAgent: 2,
			total: 2,
		});
		expect(relPlusLinked.visibleConnections.map((c) => c.id)).toEqual(["c-2"]);
		expect(relPlusLinked.visibleFindings.map((f) => f.id)).toEqual(["f-1", "f-3"]);
		expect(relPlusLinked.hiddenCount).toBe(1);

		// Exact Round 2 excludes cross-round connection c-1 (R2 -> R1), whereas cumulative Round 2 includes it
		const exactR2 = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: 2,
			roundMode: "exact",
			activeRelationships: new Set(),
			searchQuery: "",
		});
		expect(exactR2.effectiveRound).toBe(2);
		expect(exactR2.visibleFindings.map((f) => f.id)).toEqual(["f-2"]);
		expect(exactR2.visibleConnections).toEqual([]);

		// Search edge cases: whitespace -> null, unmatched -> empty Set, thesis label & full agent label match
		const whitespaceSearch = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set(),
			searchQuery: "   ",
		});
		expect(whitespaceSearch.searchMatchIds).toBeNull();

		const noMatchSearch = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set(),
			searchQuery: "zzzz-nonexistent",
		});
		expect(noMatchSearch.searchMatchIds).toEqual(new Set());

		const thesisLabelSearch = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set(),
			searchQuery: "T1",
		});
		expect(thesisLabelSearch.searchMatchIds).toEqual(new Set(["thesis:th-1"]));

		const agentLabelSearch = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set(),
			searchQuery: "regulatory",
		});
		expect(agentLabelSearch.searchMatchIds).toEqual(new Set(["f-2"]));
	});

	it("supports prebuilt agentMap in filterGraphData and standalone computeSearchMatchIds", () => {
		const agentMap = buildAgentMap(agentMeta);
		const structural = filterGraphData({
			findings,
			connections,
			theses,
			agentMeta,
			agentMap,
			hiddenAgents: new Set(),
			connectedOnly: false,
			selectedRound: null,
			activeRelationships: new Set(),
			searchQuery: "",
		});
		expect(structural.searchMatchIds).toBeNull();

		expect(
			computeSearchMatchIds(
				structural.visibleFindings,
				structural.visibleTheses,
				structural.findingIndexMap,
				structural.thesisIndexMap,
				agentMap,
				"   ",
			),
		).toBeNull();

		expect(
			computeSearchMatchIds(
				structural.visibleFindings,
				structural.visibleTheses,
				structural.findingIndexMap,
				structural.thesisIndexMap,
				agentMap,
				"copyright",
			),
		).toEqual(new Set(["f-2", "thesis:th-1"]));

		expect(
			computeSearchMatchIds(
				structural.visibleFindings,
				structural.visibleTheses,
				structural.findingIndexMap,
				structural.thesisIndexMap,
				agentMap,
				"t2",
			),
		).toEqual(new Set(["thesis:th-2"]));

		expect(
			computeSearchMatchIds(
				structural.visibleFindings,
				structural.visibleTheses,
				structural.findingIndexMap,
				structural.thesisIndexMap,
				agentMap,
				"#1",
			),
		).toEqual(new Set(["f-1"]));
	});
});
