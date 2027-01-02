import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { answerOfflineQuestion } from "./offline-followup";
import { getSuggestedQuestions } from "./suggested-questions";
import type { StructuredSummary, TaskState } from "./types";

const DEMO_DIR = resolve(process.cwd(), "frontend/public/demo-runs");

function loadDemoRun(slug: string): { state: TaskState; summary: StructuredSummary } {
	const state = JSON.parse(readFileSync(resolve(DEMO_DIR, slug, "snapshot.json"), "utf8")) as TaskState;
	const rawSummary = JSON.parse(readFileSync(resolve(DEMO_DIR, slug, "summary.json"), "utf8")) as {
		summary?: StructuredSummary;
	} & Partial<StructuredSummary>;
	return { state, summary: (rawSummary.summary ?? rawSummary) as StructuredSummary };
}

const mockState: TaskState = {
	taskId: "openai-acquisition",
	prompt: "Due diligence on acquiring OpenAI",
	title: "Due diligence on acquiring OpenAI",
	selectedAgents: ["financial", "operational", "legal", "market", "management"],
	status: "completed",
	startedAt: "2026-03-14T17:35:24.816Z",
	completedAt: "2026-03-14T17:50:06.209Z",
	roundState: {
		round_number: 6,
		round_phase: "complete",
		agents_ready: [],
		started_at: "2026-03-14T17:35:24.816Z",
	},
	agents: [
		{
			agent_id: "financial",
			status: "round_ready",
			current_task: null,
			current_round: 6,
			findings_count: 1,
			last_heartbeat: "2026-03-14T17:50:00.000Z",
		},
		{
			agent_id: "legal",
			status: "round_ready",
			current_task: null,
			current_round: 6,
			findings_count: 1,
			last_heartbeat: "2026-03-14T17:50:00.000Z",
		},
	],
	agentMeta: [
		{ id: "financial", label: "FINANCIAL", color: "#c084fc", description: "Financial DD" },
		{ id: "legal", label: "LEGAL & REGULATORY", color: "#fb923c", description: "Legal DD" },
	],
	findings: [
		{
			id: "11111111-1111-1111-1111-111111111111",
			agent_id: "financial",
			round: 1,
			category: "valuation",
			title: "Annualized Revenue Surges Past $25B Despite Compute Burn",
			description: "Strong AI momentum offset by multi-billion compute losses and Stargate capex commitments.",
			confidence: 0.9,
			tags: ["revenue", "compute", "burn", "ai"],
			references: [{ title: "Stargate Capex Ledger", snippet: "Special purpose vehicle debt covenants" }],
			parent_finding_id: null,
			created_at: "2026-03-14T17:36:00.000Z",
		},
		{
			id: "22222222-2222-2222-2222-222222222222",
			agent_id: "legal",
			round: 2,
			category: "litigation",
			title: "Active Copyright Lawsuits and Antitrust Review Create Acquisition Overhang",
			description: "Ongoing copyright litigation and FTC scrutiny could delay closing or trigger structural remedies.",
			confidence: 0.85,
			tags: ["copyright", "antitrust", "ftc", "ip"],
			references: [],
			parent_finding_id: null,
			created_at: "2026-03-14T17:38:00.000Z",
		},
	],
	connections: [
		{
			id: "c-1",
			from_finding_id: "22222222-2222-2222-2222-222222222222",
			to_finding_id: "11111111-1111-1111-1111-111111111111",
			relationship: "contradicts",
			strength: 0.78,
			reasoning:
				"Regulatory remedies (finding 22222222-2222-2222-2222-222222222222) could constrain monetization of the $25B revenue run rate.",
			created_by: "legal",
			round: 2,
			created_at: "2026-03-14T17:39:00.000Z",
		},
	],
	theses: [
		{
			id: "th-1",
			title: "Narrow Single-Agent Regulatory Thesis",
			thesis: "Standalone antitrust thesis.",
			evidence: [
				{ finding_id: "22222222-2222-2222-2222-222222222222", reasoning: "Closing risk", relevance: "primary" },
			],
			connections_used: [],
			confidence: 0.84,
			market_size: null,
			timing: null,
			risks: ["FTC antitrust delay"],
			votes: [{ agent_id: "legal", vote: "support", reasoning: "Clear enforcement timeline" }],
			status: "proposed",
			created_by: "legal",
			created_at: "2026-03-14T17:44:00.000Z",
		},
		{
			id: "th-2",
			title: "High-Growth Infrastructure Bet Tempered by Legal and Capital Risk",
			thesis:
				"Revenue scale is exceptional, but capital intensity and copyright exposure require valuation discipline.",
			evidence: [
				{
					finding_id: "11111111-1111-1111-1111-111111111111",
					reasoning: "Top-line growth anchor",
					relevance: "primary",
				},
				{ finding_id: "22222222-2222-2222-2222-222222222222", reasoning: "Key closing risk", relevance: "primary" },
			],
			connections_used: ["c-1"],
			confidence: 0.84,
			market_size: "$500B+",
			timing: "2026-2027",
			risks: ["FTC antitrust delay", "Stargate capex overrun"],
			votes: [
				{ agent_id: "financial", vote: "support", reasoning: "Revenue trajectory justifies structured deal" },
				{ agent_id: "legal", vote: "challenge", reasoning: "Copyright damages remain unquantified" },
			],
			status: "validated",
			created_by: "financial",
			created_at: "2026-03-14T17:45:00.000Z",
		},
	],
	activity: [],
};

const mockSummary: StructuredSummary = {
	headline: "High-growth AI leader faces material legal and capital risks.",
	overview:
		"Agents converged on exceptional revenue traction paired with antitrust and infrastructure financing risks.",
	narrative: [],
	themes: [],
	theses: [
		{
			id: "th-2",
			title: "High-Growth Infrastructure Bet Tempered by Legal and Capital Risk",
			confidence: 0.84,
			consensus: "contested",
			oneLiner: "Exceptional growth balanced against regulatory and capex risks.",
		},
	],
	recommendations: [
		{
			action: "Audit Stargate compute financing commitments",
			priority: "high",
			reasoning: "Largest balance-sheet risk",
		},
		{ action: "Ring-fence copyright litigation exposure via escrow", priority: "high" },
	],
	keyDebates: [
		{
			topic: "Valuation vs Regulatory Risk",
			agents: ["financial", "legal"],
			summary: "Financial highlighted $25B run rate while Legal emphasized unquantified copyright damages.",
			resolution: "partially_resolved",
		},
	],
	blindSpots: [
		{
			topic: "Enterprise net dollar retention",
			coveredBy: ["financial"],
			missedBy: ["legal"],
			impact: "Limits precision on long-term margin durability.",
		},
	],
	stats: {
		findings: 2,
		connections: 1,
		theses: 2,
		agentsActive: 2,
		roundsCompleted: 6,
		crossAgentConnectionRate: 1,
		reactionsTotal: 1,
		reactionsCompleted: 1,
		reactionsSkipped: 0,
		conversationThreads: 0,
	},
	evidenceChains: [],
	tensionMap: [
		{
			id: "c-1",
			findingA: {
				id: "22222222-2222-2222-2222-222222222222",
				title: "Active Copyright Lawsuits and Antitrust Review Create Acquisition Overhang",
				agent: "legal",
				confidence: 0.85,
			},
			findingB: {
				id: "11111111-1111-1111-1111-111111111111",
				title: "Annualized Revenue Surges Past $25B Despite Compute Burn",
				agent: "financial",
				confidence: 0.9,
			},
			relationship: "contradicts",
			reasoning: "Regulatory remedies could constrain revenue monetization.",
		},
	],
	riskMatrix: [
		{
			title: "Copyright Litigation Liability",
			severity: "high",
			source: "challenge_vote",
			description: "Unquantified damages from active media lawsuits.",
			relatedFindingIds: ["22222222-2222-2222-2222-222222222222"],
		},
	],
	confidenceDistribution: { high: 2, medium: 0, low: 0, averageConfidence: 0.875, agentAgreement: 0.5 },
	disagreementScore: { challengeVoteRatio: 0.5, tensionCount: 1, unresolvedTensions: 1 },
	agentBreakdown: [],
	sources: [],
	reactionDialogues: [
		{
			findingId: "11111111-1111-1111-1111-111111111111",
			findingTitle: "Annualized Revenue Surges Past $25B Despite Compute Burn",
			findingAgent: "financial",
			round: 1,
			reactions: [
				{
					agentId: "market",
					text: "Commercial demand signal remains robust.",
					status: "reacted",
				},
				{
					agentId: "legal",
					text: "Off-balance-sheet compute SPVs create contingent guarantor liability.",
					status: "reacted",
				},
			],
		},
	],
	conversationThreads: [],
	tagOverlap: { sharedTags: [], blindSpotTags: [] },
	agentEvolution: [],
};

describe("offline-followup", () => {
	it("returns 4 suggested question chips", () => {
		const chips = getSuggestedQuestions(mockState, mockSummary);
		expect(chips).toHaveLength(4);
		expect(chips.every((q) => q.trim().length > 10)).toBe(true);
	});

	it("answers disagreement, risk, thesis, recommendation, and agent-focused queries cleanly", () => {
		const disagreements = answerOfflineQuestion("Where did agents disagree most?", mockState, mockSummary);
		expect(disagreements).toContain("Valuation vs Regulatory Risk");
		expect(disagreements).toContain("Legal");
		expect(disagreements).toContain("50%");

		const risks = answerOfflineQuestion("What are the highest-severity risks and tensions?", mockState, mockSummary);
		expect(risks).toContain("Copyright Litigation Liability");
		expect(risks).toContain("Enterprise net dollar retention");

		const thesis = answerOfflineQuestion("Explain T2 and its evidence", mockState, mockSummary);
		expect(thesis).toContain("84%");
		expect(thesis).toContain("1 support / 1 challenge");
		expect(thesis).toContain("R1");

		const recs = answerOfflineQuestion("What are the recommended next steps?", mockState, mockSummary);
		expect(recs).toContain("Audit Stargate compute financing commitments");

		const shouldAcquire = answerOfflineQuestion("Should we acquire OpenAI?", mockState, mockSummary);
		expect(shouldAcquire).toContain("Recommended Next Steps");

		const agent = answerOfflineQuestion("What did Legal find?", mockState, mockSummary);
		expect(agent).toContain("Legal Agent Analysis");
		expect(agent).toContain("Copyright Lawsuits");

		const longAgentQuery = answerOfflineQuestion(
			"Summarize everything the Financial agent uncovered across all rounds",
			mockState,
			mockSummary,
		);
		expect(longAgentQuery).toContain("Financial Agent Analysis");
	});

	it("breaks strongest-thesis confidence ties deterministically by distinct evidence agents then total votes", () => {
		const strongest = answerOfflineQuestion("Explain the strongest thesis and its evidence", mockState, mockSummary);
		expect(strongest).toContain("T2: High-Growth Infrastructure Bet Tempered by Legal and Capital Risk");
		expect(strongest).toContain("2 agents");
	});

	it("does not hijack topical thesis or investment/acquisition questions into strongest-thesis or recommendations", () => {
		const topicalThesis = answerOfflineQuestion("Explain the legal thesis on copyright", mockState, mockSummary);
		expect(topicalThesis).toContain("Copyright");
		expect(topicalThesis).not.toContain("### Recommended Next Steps");

		const acquisitionTopic = answerOfflineQuestion(
			"What acquisition copyright overhang did Legal flag?",
			mockState,
			mockSummary,
		);
		expect(acquisitionTopic).not.toContain("### Recommended Next Steps");
		expect(acquisitionTopic).toContain("Active Copyright Lawsuits");
	});

	it("prevents short-token prefix bugs (e.g. 'airlines' must not match 'ai'; 'issued' must not match 'ip')", () => {
		const airlines = answerOfflineQuestion("airlines passenger yield", mockState, mockSummary);
		expect(airlines).toContain("No direct graph matches");

		const issued = answerOfflineQuestion("issued passport validity", mockState, mockSummary);
		expect(issued).toContain("No direct graph matches");
	});

	it("supports 1-hop graph expansion, indexed references/reactions, UUID resolution, multi-agent comparison, null summary, and out-of-range T99", () => {
		// Reference snippet hits finding #1 -> 1-hop expands to contradiction c-1 and parent thesis T2, with UUID resolved to #2
		const refHit = answerOfflineQuestion(
			"Tell me about special purpose vehicle debt covenants",
			mockState,
			mockSummary,
		);
		expect(refHit).toContain("Annualized Revenue Surges Past $25B");
		expect(refHit).toContain("Related Cross-Agent Links");
		expect(refHit).toContain("Relevant Theses");
		expect(refHit).toContain("T2:");
		expect(refHit).toContain("#2");
		expect(refHit).not.toContain("22222222-2222-2222-2222-222222222222");

		// Reaction dialogue selects the specific reaction matching the query (not blindly the first one)
		const reactionHit = answerOfflineQuestion("contingent guarantor liability", mockState, mockSummary);
		expect(reactionHit).toContain("Related Peer Reactions");
		expect(reactionHit).toContain("Legal");
		expect(reactionHit).toContain("contingent guarantor liability");

		// Hyphenated terms match space-separated queries
		const hyphenHit = answerOfflineQuestion("balance sheet compute SPVs", mockState, mockSummary);
		expect(hyphenHit).toContain("Off-balance-sheet");

		// Topical question mentioning two agents without a comparison cue retrieves topic instead of generic comparison
		const twoAgentTopic = answerOfflineQuestion(
			"What did Financial and Legal say about Stargate?",
			mockState,
			mockSummary,
		);
		expect(twoAgentTopic).not.toContain("Financial vs Legal Comparison");
		expect(twoAgentTopic).toContain("Stargate");

		// Multi-agent comparison
		const cmp = answerOfflineQuestion("Compare Financial vs Legal", mockState, mockSummary);
		expect(cmp).toContain("Financial vs Legal Comparison");
		expect(cmp).toContain("Direct Cross-Agent Connections");
		expect(cmp).toContain("Thesis Positions");

		// Out-of-range T99
		const missingThesis = answerOfflineQuestion("Explain T99", mockState, mockSummary);
		expect(missingThesis).toContain("Thesis T99 Not Found");
		expect(missingThesis).toContain("T1:");
		expect(missingThesis).toContain("T2:");

		// Null-summary fallback
		const noSummary = answerOfflineQuestion("What are the recommended next steps?", mockState, null);
		expect(noSummary).toContain("Recommended Next Steps");
		expect(noSummary).toContain("High-Growth Infrastructure Bet");
	});

	it("retrieves grounded answers accurately across all 3 real bundled demo datasets", () => {
		const rawUuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

		const openai = loadDemoRun("openai-acquisition");
		const openaiAcq = answerOfflineQuestion(
			"What are the Pentagon agreement terms in the OpenAI acquisition?",
			openai.state,
			openai.summary,
		);
		expect(openaiAcq).not.toContain("### Recommended Next Steps");
		expect(openaiAcq).toContain("Pentagon");
		expect(rawUuidRe.test(openaiAcq)).toBe(false);

		const openaiStrongest = answerOfflineQuestion(
			"Explain the strongest thesis and its evidence",
			openai.state,
			openai.summary,
		);
		// T1 and T2 tie at 0.85 confidence; T2 has more evidence agents & votes
		expect(openaiStrongest).toContain("T2:");
		expect(rawUuidRe.test(openaiStrongest)).toBe(false);

		const openaiTopicalThesis = answerOfflineQuestion(
			"Explain the legal thesis on copyright",
			openai.state,
			openai.summary,
		);
		expect(openaiTopicalThesis).toContain("T1:");
		expect(rawUuidRe.test(openaiTopicalThesis)).toBe(false);

		const spacex = loadDemoRun("spacex-investment");
		const spacexInv = answerOfflineQuestion(
			"How does SpaceX investment relate to FAA regulatory scrutiny?",
			spacex.state,
			spacex.summary,
		);
		expect(spacexInv).not.toContain("### Recommended Next Steps");
		expect(spacexInv).toContain("FAA");
		expect(rawUuidRe.test(spacexInv)).toBe(false);

		const spacexCmp = answerOfflineQuestion("Compare Legal vs Operational", spacex.state, spacex.summary);
		expect(spacexCmp).toContain("Legal vs Operational Comparison");

		const stripe = loadDemoRun("stripe-ipo");
		const stripeQuery = answerOfflineQuestion(
			"What is Stripe's valuation and tender offer status?",
			stripe.state,
			stripe.summary,
		);
		expect(stripeQuery).toContain("Stripe");
		expect(stripeQuery).toContain("Valuation");
		expect(rawUuidRe.test(stripeQuery)).toBe(false);
	});

	it("handles multi-thesis comparison, entity-specific risk queries without hijacking, and Markdown escaping", () => {
		// Multi-thesis comparison ("Compare T1 and T2") covers both theses
		const mockCmp = answerOfflineQuestion("Compare T1 and T2", mockState, mockSummary);
		expect(mockCmp).toContain("Comparing T1 vs T2");
		expect(mockCmp).toContain("T1: Narrow Single-Agent Regulatory Thesis");
		expect(mockCmp).toContain("T2: High-Growth Infrastructure Bet Tempered by Legal and Capital Risk");
		expect(mockCmp).toContain("Votes & Challenges");
		expect(mockCmp).toContain("Shared vs Diverging Evidence");

		const openai = loadDemoRun("openai-acquisition");
		const openaiCmp = answerOfflineQuestion("Compare T1 and T2", openai.state, openai.summary);
		expect(openaiCmp).toContain("Comparing T1 vs T2");
		expect(openaiCmp).toContain("T1:");
		expect(openaiCmp).toContain("T2:");
		expect(openaiCmp).toContain("**Status:** contested");
		expect(openaiCmp).not.toContain("**Status:** proposed");

		const openaiT1 = answerOfflineQuestion("Explain T1", openai.state, openai.summary);
		expect(openaiT1).toContain("**Status:** contested");
		expect(openaiT1).not.toContain("**Status:** proposed");

		// Unchallenged proposed thesis keeps proposed; validated thesis with challenge keeps validated
		expect(answerOfflineQuestion("Explain T1", mockState, mockSummary)).toContain("**Status:** proposed");
		expect(answerOfflineQuestion("Explain T2", mockState, mockSummary)).toContain("**Status:** validated");

		// Entity-specific risk query is NOT hijacked by generic risk dump; returns FAA / Starship #20 at top
		const spacex = loadDemoRun("spacex-investment");
		const faaRisks = answerOfflineQuestion("What are the FAA risks for Starship?", spacex.state, spacex.summary);
		expect(faaRisks).not.toContain("### Highest-Severity Risks & Tensions");
		expect(faaRisks).toContain("### Grounded Findings");
		expect(faaRisks).toContain("#20 SpaceX Faces FAA Licensing Delays for Starship Test Flights");
		expect(faaRisks.indexOf("### Grounded Findings")).toBeLessThan(
			faaRisks.indexOf("### Relevant Theses") === -1
				? Number.POSITIVE_INFINITY
				: faaRisks.indexOf("### Relevant Theses"),
		);

		// Agent-scoped topical risk query is NOT hijacked by generic risk dump
		const finValRisks = answerOfflineQuestion("What are Financial's valuation risks?", mockState, mockSummary);
		expect(finValRisks).not.toContain("### Highest-Severity Risks & Tensions");
		expect(finValRisks).toContain("Annualized Revenue Surges Past $25B");

		// Unmatched user query escapes Markdown metacharacters & URLs
		const injected = answerOfflineQuestion(
			"zzzzq [click](https://evil.example.com) **bold** `code`",
			mockState,
			mockSummary,
		);
		expect(injected).toContain("No direct graph matches");
		expect(injected).not.toContain("[click](https://evil.example.com)");
		expect(injected).not.toContain("**bold**");
		expect(injected).not.toContain("`code`");
		expect(injected).not.toContain("https://evil.example.com");
	});

	it("handles empty, whitespace, and punctuation-only queries and empty TaskState cleanly", () => {
		const emptyState: TaskState = {
			taskId: "empty-task",
			prompt: "Evaluate new market entry",
			title: "",
			selectedAgents: [],
			status: "running",
			startedAt: "2026-03-14T17:35:00.000Z",
			completedAt: null,
			roundState: {
				round_number: 0,
				round_phase: "active",
				agents_ready: [],
				started_at: "2026-03-14T17:35:00.000Z",
			},
			agents: [],
			agentMeta: [],
			findings: [],
			connections: [],
			theses: [],
			activity: [],
		};

		for (const blankQuery of ["", "   ", "??!!", "— ..."]) {
			const onPopulated = answerOfflineQuestion(blankQuery, mockState, mockSummary);
			expect(onPopulated).toContain(mockSummary.headline);
			expect(onPopulated).not.toContain("No direct graph matches");

			const onEmpty = answerOfflineQuestion(blankQuery, emptyState, null);
			expect(onEmpty).toContain("### Evaluate new market entry");
			expect(onEmpty).toContain("**0** findings");
			expect(onEmpty).not.toContain("No direct graph matches");
		}

		const unmatchedEmpty = answerOfflineQuestion("quantum computing margins", emptyState, null);
		expect(unmatchedEmpty).toContain("No direct graph matches");
		expect(unmatchedEmpty).toContain("no recorded findings yet");
	});

	it("avoids false-positive T<N> thesis hijacking while preserving explicit out-of-range thesis queries", () => {
		const domainState: TaskState = {
			...mockState,
			findings: [
				...mockState.findings,
				{
					id: "33333333-3333-3333-3333-333333333333",
					agent_id: "financial",
					round: 2,
					category: "infrastructure",
					title: "NVIDIA T4 GPU Supply Tightens Across Inference Clusters",
					description: "Legacy NVIDIA T4 GPU availability and T10 Treasury yield swings pressure inference economics.",
					confidence: 0.82,
					tags: ["nvidia", "gpu", "t4", "t10", "yield", "t0"],
					references: [],
					parent_finding_id: null,
					created_at: "2026-03-14T17:40:00.000Z",
				},
			],
		};

		// T0 is never a thesis reference
		const t0Answer = answerOfflineQuestion("What is T0?", domainState, mockSummary);
		expect(t0Answer).not.toContain("Thesis T0 Not Found");

		// Bare out-of-range T4 / T10 with domain tokens fall through to BM25F
		const nvidiaT4 = answerOfflineQuestion("What about NVIDIA T4 GPU supply?", domainState, mockSummary);
		expect(nvidiaT4).not.toContain("Thesis T4 Not Found");
		expect(nvidiaT4).toContain("NVIDIA T4 GPU Supply Tightens");

		const t10Yield = answerOfflineQuestion("How does T10 yield affect valuation?", domainState, mockSummary);
		expect(t10Yield).not.toContain("Thesis T10 Not Found");
		expect(t10Yield).toContain("T10 Treasury yield");

		// Explicit out-of-range queries still return Thesis Not Found
		expect(answerOfflineQuestion("Explain T99", domainState, mockSummary)).toContain("### Thesis T99 Not Found");
		expect(answerOfflineQuestion("Tell me about thesis 99", domainState, mockSummary)).toContain(
			"### Thesis T99 Not Found",
		);
		expect(answerOfflineQuestion("Tell me about thesis 99 GPU supply", domainState, mockSummary)).toContain(
			"### Thesis T99 Not Found",
		);
		expect(answerOfflineQuestion("What is T4?", domainState, mockSummary)).toContain("### Thesis T4 Not Found");
	});

	it("guards recommendations/verdict route against agent- or topic-narrowed queries", () => {
		const legalAntitrust = answerOfflineQuestion("What did Legal recommend on antitrust?", mockState, mockSummary);
		expect(legalAntitrust).not.toContain("### Recommended Next Steps");
		expect(legalAntitrust).toContain("Active Copyright Lawsuits and Antitrust Review");

		const juryVerdict = answerOfflineQuestion("Did the jury reach a verdict on the lawsuit?", mockState, mockSummary);
		expect(juryVerdict).not.toContain("### Recommended Next Steps");
		expect(juryVerdict).toContain("Active Copyright Lawsuits");

		// Agent-only recommendation query routes cleanly to agent focus rather than generic Next Steps
		const legalOnly = answerOfflineQuestion("What did Legal recommend?", mockState, mockSummary);
		expect(legalOnly).not.toContain("### Recommended Next Steps");
		expect(legalOnly).toContain("Legal Agent Analysis");

		// Broad recommendation queries still route to Recommended Next Steps
		expect(answerOfflineQuestion("What are the recommended next steps?", mockState, mockSummary)).toContain(
			"### Recommended Next Steps",
		);
		expect(answerOfflineQuestion("What is the final verdict?", mockState, mockSummary)).toContain(
			"### Recommended Next Steps",
		);
	});

	it("surfaces raw contradicts connections in answerRisks when summary is null and never emits a bare heading", () => {
		const emptyRiskState: TaskState = {
			...mockState,
			findings: [],
			connections: [],
			theses: [],
		};
		const emptyRisks = answerOfflineQuestion("What are the highest-severity risks and tensions?", emptyRiskState, null);
		expect(emptyRisks).toContain("### Highest-Severity Risks & Tensions");
		expect(emptyRisks.split("\n").length).toBeGreaterThan(1);
		expect(emptyRisks).toContain("No high-severity risks, contradictions, or blind spots were recorded");

		const nullSummaryState: TaskState = {
			...mockState,
			theses: [],
		};
		const rawContradictionRisks = answerOfflineQuestion(
			"What are the highest-severity risks and tensions?",
			nullSummaryState,
			null,
		);
		expect(rawContradictionRisks).toContain("### Top Unresolved Tensions");
		expect(rawContradictionRisks).toContain("#2 Active Copyright Lawsuits");
		expect(rawContradictionRisks).toContain("#1 Annualized Revenue Surges Past $25B");
		expect(rawContradictionRisks).not.toContain("22222222-2222-2222-2222-222222222222");
	});

	it("preserves short financial and domain compound tokens (M&A, R&D, S-1, P/E, P&L, Y/Y, B2B, Q1)", () => {
		const compoundState: TaskState = {
			...mockState,
			findings: [
				...mockState.findings,
				{
					id: "44444444-4444-4444-4444-444444444444",
					agent_id: "legal",
					round: 2,
					category: "corporate",
					title: "M&A Closing Conditions and S-1 Filing Readiness",
					description: "Cross-border M&A approval hinges on S-1 disclosure completeness and Q1 audit sign-off.",
					confidence: 0.86,
					tags: ["M&A", "S-1", "Q1"],
					references: [],
					parent_finding_id: null,
					created_at: "2026-03-14T17:41:00.000Z",
				},
				{
					id: "55555555-5555-5555-5555-555555555555",
					agent_id: "financial",
					round: 3,
					category: "financials",
					title: "R&D Spending Accelerates Across B2B Infrastructure",
					description: "Elevated R&D outlays expand P&L losses while P/E multiples compress 15% Y/Y.",
					confidence: 0.88,
					tags: ["R&D", "B2B", "P/E", "P&L"],
					references: [],
					parent_finding_id: null,
					created_at: "2026-03-14T17:42:00.000Z",
				},
			],
		};

		const maRisks = answerOfflineQuestion("What are the M&A risks?", compoundState, mockSummary);
		expect(maRisks).not.toContain("### Highest-Severity Risks & Tensions");
		expect(maRisks).toContain("M&A Closing Conditions");

		const rdSpending = answerOfflineQuestion("How is R&D spending trending?", compoundState, mockSummary);
		expect(rdSpending).toContain("R&D Spending Accelerates");

		const s1Filing = answerOfflineQuestion("What is the S-1 filing status?", compoundState, mockSummary);
		expect(s1Filing).toContain("S-1 Filing Readiness");

		const peMultiple = answerOfflineQuestion("What happened to P/E and Y/Y P&L?", compoundState, mockSummary);
		expect(peMultiple).toContain("R&D Spending Accelerates");

		const openai = loadDemoRun("openai-acquisition");
		const openaiMaRisks = answerOfflineQuestion("What are the M&A risks?", openai.state, openai.summary);
		expect(openaiMaRisks).not.toContain("No direct graph matches");
		expect(openaiMaRisks).toMatch(/acquisition|acquiring|risk/i);
	});

	it("gives substantive answers for every suggested question chip on empty, no-contradiction, and no-thesis graphs", () => {
		const emptyState: TaskState = {
			...mockState,
			findings: [],
			connections: [],
			theses: [],
		};

		const emptyChips = getSuggestedQuestions(emptyState, null);
		expect(emptyChips).toContain("How did the agents converge across rounds?");
		expect(emptyChips).toContain("What are the highest-confidence findings?");
		for (const chip of emptyChips) {
			const answer = answerOfflineQuestion(chip, emptyState, null);
			expect(answer).not.toContain("No direct graph matches");
			const nonEmptyLines = answer
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean);
			expect(nonEmptyLines.length).toBeGreaterThanOrEqual(2);
		}

		const noContraNoThesisState: TaskState = {
			...mockState,
			connections: [
				{
					...mockState.connections[0],
					relationship: "supports",
				},
			],
			theses: [],
		};

		const chips = getSuggestedQuestions(noContraNoThesisState, null);
		expect(chips).toContain("How did the agents converge across rounds?");
		expect(chips).toContain("What are the highest-confidence findings?");

		for (const chip of chips) {
			const answer = answerOfflineQuestion(chip, noContraNoThesisState, null);
			expect(answer).not.toContain("No direct graph matches");
			const nonEmptyLines = answer
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean);
			expect(nonEmptyLines.length).toBeGreaterThanOrEqual(2);
		}

		const convergence = answerOfflineQuestion(
			"How did the agents converge across rounds?",
			noContraNoThesisState,
			null,
		);
		expect(convergence).toContain("### Round-by-Round Convergence");
		expect(convergence).toContain("**R1:**");
		expect(convergence).toContain("**R2:**");

		const topFindings = answerOfflineQuestion("What are the highest-confidence findings?", noContraNoThesisState, null);
		expect(topFindings).toContain("### Highest-Confidence Findings");
		expect(topFindings).toContain("#1 Annualized Revenue Surges Past $25B");
		expect(topFindings).toContain("90%");
		expect(topFindings.indexOf("#1 Annualized Revenue")).toBeLessThan(topFindings.indexOf("#2 Active Copyright"));
	});

	it("returns graceful answers without throwing on partial or malformed TaskState and StructuredSummary", () => {
		const partialState = {
			taskId: "partial-1",
			prompt: "Assess partial state",
			findings: [
				{
					id: "f-partial",
					agent_id: "financial",
					round: 1,
					category: "revenue",
					title: "Partial Finding",
					description: "Missing tags and references arrays",
					confidence: 0.75,
				},
			],
			theses: [
				{
					id: "th-partial",
					title: "Partial Thesis",
					thesis: "Missing evidence, votes, and risks arrays",
					confidence: 0.8,
					status: "proposed",
					created_by: "financial",
				},
			],
		} as unknown as TaskState;

		const emptyMalformedState = {
			taskId: "malformed-2",
			prompt: "Malformed arrays",
			findings: null,
			connections: "not-an-array",
			theses: undefined,
			agents: null,
		} as unknown as TaskState;

		const partialSummary = {
			headline: "Partial Summary Headline",
			riskMatrix: [{ title: "Incomplete risk", description: "Missing severity" }],
			keyDebates: [{ topic: "Incomplete debate", summary: "Missing agents" }],
			blindSpots: [{ topic: "Incomplete blindspot", impact: "Missing arrays" }],
		} as unknown as StructuredSummary;

		const queries = [
			"",
			"Where did agents disagree most?",
			"What are the highest-severity risks and tensions?",
			"Explain T1",
			"How did the agents converge across rounds?",
			"What are the highest-confidence findings?",
			"What are the recommended next steps?",
			"What did Financial find?",
			"Tell me about Partial Finding",
		];

		for (const q of queries) {
			expect(answerOfflineQuestion(q, partialState, partialSummary).length).toBeGreaterThan(10);
			expect(answerOfflineQuestion(q, emptyMalformedState, null).length).toBeGreaterThan(10);
		}
		expect(answerOfflineQuestion("overview", null as unknown as TaskState, null)).toContain("0");
	});
});
