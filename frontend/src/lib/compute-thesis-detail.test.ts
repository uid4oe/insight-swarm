import { describe, expect, it } from "vitest";
import { computeThesisDetail } from "./compute-thesis-detail";
import type { Connection, Finding, InvestmentThesis } from "./types";

function makeFinding(id: string, agent_id: string, parent_finding_id: string | null = null, round = 1): Finding {
	return {
		id,
		agent_id,
		round,
		category: "analysis",
		title: `Finding ${id}`,
		description: `Description for ${id}`,
		confidence: 0.85,
		tags: [],
		references: [],
		parent_finding_id,
		created_at: "2026-03-14T17:35:00.000Z",
	};
}

function makeConnection(
	id: string,
	from_finding_id: string,
	to_finding_id: string,
	relationship: Connection["relationship"] = "supports",
): Connection {
	return {
		id,
		from_finding_id,
		to_finding_id,
		relationship,
		strength: 0.8,
		reasoning: "Linked evidence",
		created_by: "market",
		round: 2,
		created_at: "2026-03-14T17:36:00.000Z",
	};
}

describe("computeThesisDetail", () => {
	it("backtracks evidence findings, ancestor reaction chains, relevant connections, and emergence score", () => {
		const root = makeFinding("f-root", "operational", null, 1);
		const mid = makeFinding("f-mid", "financial", "f-root", 2);
		const leaf = makeFinding("f-leaf", "legal", "f-mid", 3);
		const independent = makeFinding("f-ind", "market", null, 1);
		const unrelated = makeFinding("f-other", "management", null, 1);

		const cUsed = makeConnection("c-used", "f-leaf", "f-ind");
		const cTouching = makeConnection("c-touch", "f-ind", "f-other");
		const cUnrelated = makeConnection("c-none", "f-root", "f-other");

		const thesis: InvestmentThesis = {
			id: "th-1",
			title: "Multi-agent convergence thesis",
			thesis: "Cross-domain synthesis",
			evidence: [
				{ finding_id: "f-leaf", reasoning: "Legal risk", relevance: "primary" },
				{ finding_id: "f-ind", reasoning: "Market tailwind", relevance: "supporting" },
				{ finding_id: "f-missing", reasoning: "Missing finding should be skipped", relevance: "contextual" },
			],
			connections_used: ["c-used", "c-missing"],
			confidence: 0.88,
			market_size: "$50B",
			timing: "2026",
			risks: ["Execution"],
			votes: [],
			status: "validated",
			created_by: "financial",
			created_at: "2026-03-14T17:45:00.000Z",
		};

		const detail = computeThesisDetail(
			{
				findings: [root, mid, leaf, independent, unrelated],
				connections: [cUsed, cTouching, cUnrelated],
				theses: [thesis],
			},
			"th-1",
		);

		expect(detail).not.toBeNull();
		expect(detail?.evidenceFindings.map((f) => f.id)).toEqual(["f-leaf", "f-ind"]);
		expect(detail?.connectionsUsed.map((c) => c.id)).toEqual(["c-used"]);
		expect(detail?.allRelevantConnections.map((c) => c.id)).toEqual(["c-used", "c-touch"]);
		expect(detail?.reactionChains["f-leaf"]?.map((f) => f.id)).toEqual(["f-mid", "f-root"]);
		expect(detail?.reactionChains["f-ind"]).toBeUndefined();
		expect(detail?.emergence_score).toBe(2);
	});

	it("returns null for unknown thesis IDs and guards against parent cycles at any depth", () => {
		const a = makeFinding("f-a", "financial", "f-b");
		const b = makeFinding("f-b", "legal", "f-c");
		const c = makeFinding("f-c", "market", "f-b");
		const thesis: InvestmentThesis = {
			id: "th-cycle",
			title: "Cycle guard",
			thesis: "Safe backtracking",
			evidence: [{ finding_id: "f-a", reasoning: "Primary", relevance: "primary" }],
			connections_used: [],
			confidence: 0.7,
			market_size: null,
			timing: null,
			risks: [],
			votes: [],
			status: "proposed",
			created_by: "financial",
			created_at: "2026-03-14T17:45:00.000Z",
		};

		expect(computeThesisDetail({ findings: [a, b, c], connections: [], theses: [thesis] }, "missing")).toBeNull();

		const detail = computeThesisDetail({ findings: [a, b, c], connections: [], theses: [thesis] }, "th-cycle");
		expect(detail?.reactionChains["f-a"]?.map((f) => f.id)).toEqual(["f-b", "f-c"]);
	});

	it("traces deep multi-hop reaction chains up to depth 20 and preserves shared ancestors across multiple evidence items", () => {
		const chainFindings: Finding[] = [];
		for (let i = 0; i < 24; i++) {
			chainFindings.push(
				makeFinding(`f-${i}`, i % 2 === 0 ? "financial" : "operational", i === 0 ? null : `f-${i - 1}`, i + 1),
			);
		}
		const branchLeaf = makeFinding("f-branch", "legal", "f-2", 4);
		const thesis: InvestmentThesis = {
			id: "th-deep",
			title: "Deep lineage thesis",
			thesis: "Multi-hop reaction graph",
			evidence: [
				{ finding_id: "f-23", reasoning: "Deepest leaf", relevance: "primary" },
				{ finding_id: "f-branch", reasoning: "Secondary branch", relevance: "supporting" },
			],
			connections_used: [],
			confidence: 0.8,
			market_size: null,
			timing: null,
			risks: [],
			votes: [],
			status: "refined",
			created_by: "legal",
			created_at: "2026-03-14T17:45:00.000Z",
		};

		const detail = computeThesisDetail(
			{ findings: [...chainFindings, branchLeaf], connections: [], theses: [thesis] },
			"th-deep",
		);
		expect(detail?.reactionChains["f-23"]).toHaveLength(20);
		expect(detail?.reactionChains["f-23"]?.[0].id).toBe("f-22");
		expect(detail?.reactionChains["f-branch"]?.map((f) => f.id)).toEqual(["f-2", "f-1", "f-0"]);
		expect(detail?.emergence_score).toBe(2);
	});

	it("preserves vote-cited counter-findings, deduplicates evidence IDs, and counts distinct agents for emergence_score", () => {
		const fFin1 = makeFinding("f-fin-1", "financial", null, 1);
		const fFin2 = makeFinding("f-fin-2", "financial", null, 2);
		const fCounter = makeFinding("f-counter", "legal", null, 2);
		const cContradict = makeConnection("c-contra", "f-counter", "f-fin-1", "contradicts");

		const thesis: InvestmentThesis = {
			id: "th-votes",
			title: "Contested thesis with vote-cited counter-evidence",
			thesis: "Revenue justifies premium",
			evidence: [
				{ finding_id: "f-fin-1", reasoning: "Primary revenue", relevance: "primary" },
				{ finding_id: "f-fin-1", reasoning: "Duplicate citation", relevance: "supporting" },
				{ finding_id: "f-fin-2", reasoning: "Same-agent margin proof", relevance: "supporting" },
			],
			connections_used: [],
			confidence: 0.85,
			market_size: null,
			timing: null,
			risks: ["Litigation"],
			votes: [
				{
					agent_id: "legal",
					vote: "challenge",
					reasoning: "Counter-finding contradicts valuation assumptions",
					supporting_evidence: ["f-counter"],
				},
			],
			status: "proposed",
			created_by: "financial",
			created_at: "2026-03-14T17:45:00.000Z",
		};

		const detail = computeThesisDetail(
			{ findings: [fFin1, fFin2, fCounter], connections: [cContradict], theses: [thesis] },
			"th-votes",
		);
		expect(detail?.evidenceFindings.map((f) => f.id)).toEqual(["f-fin-1", "f-fin-2"]);
		// Two findings from the same agent => emergence_score is 1 distinct agent
		expect(detail?.emergence_score).toBe(1);
		// Contradiction from vote-cited counter-finding touching evidence finding is included in allRelevantConnections
		expect(detail?.allRelevantConnections.map((c) => c.id)).toEqual(["c-contra"]);
		expect(detail?.thesis.votes[0].supporting_evidence).toEqual(["f-counter"]);

		// Empty evidence thesis returns emergence_score 0
		const emptyThesis: InvestmentThesis = { ...thesis, id: "th-empty", evidence: [] };
		const emptyDetail = computeThesisDetail({ findings: [fFin1], connections: [], theses: [emptyThesis] }, "th-empty");
		expect(emptyDetail?.evidenceFindings).toEqual([]);
		expect(emptyDetail?.emergence_score).toBe(0);
	});
});
