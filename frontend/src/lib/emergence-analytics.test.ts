import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildThesisIndexMap,
	CHALLENGE_RULE_MIN_RATIO,
	CONTRADICTION_MAX_RATIO,
	CONTRADICTION_MIN_RATIO,
	computeEmergenceAnalytics,
	resolveFindingUuidMentions,
	UUID_PATTERN,
} from "./emergence-analytics";
import type { Finding, StructuredSummary, TaskState } from "./types";

const DEMO_DIR = resolve(process.cwd(), "frontend/public/demo-runs");

function loadDemoRun(slug: string): { state: TaskState; summary: StructuredSummary } {
	const state = JSON.parse(readFileSync(resolve(DEMO_DIR, slug, "snapshot.json"), "utf8")) as TaskState;
	const rawSummary = JSON.parse(readFileSync(resolve(DEMO_DIR, slug, "summary.json"), "utf8")) as {
		summary?: StructuredSummary;
	} & Partial<StructuredSummary>;
	return { state, summary: (rawSummary.summary ?? rawSummary) as StructuredSummary };
}

function makeFinding(id: string, agent_id: string, round: number, confidence = 0.8): Finding {
	return {
		id,
		agent_id,
		round,
		category: "analysis",
		title: `Finding ${id}`,
		description: `Desc ${id}`,
		confidence,
		tags: [],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-14T17:35:00.000Z",
	};
}

describe("emergence-analytics", () => {
	it("exports the canonical debate and contradiction thresholds, UUID_PATTERN, and buildThesisIndexMap", () => {
		expect(CHALLENGE_RULE_MIN_RATIO).toBe(0.3);
		expect(CONTRADICTION_MIN_RATIO).toBe(0.15);
		expect(CONTRADICTION_MAX_RATIO).toBe(0.5);
		expect(new RegExp(`^${UUID_PATTERN}$`, "i").test("3891d51a-aa85-426b-8b6f-41fee20cc4f3")).toBe(true);
		const map = buildThesisIndexMap([{ id: "th-a" }, { id: "th-b" }]);
		expect(map.get("th-a")).toBe(1);
		expect(map.get("th-b")).toBe(2);
	});

	it("resolves bare, backticked, bracketed, and parenthesized finding UUIDs while leaving unknown UUIDs untouched", () => {
		const id1 = "3891d51a-aa85-426b-8b6f-41fee20cc4f3";
		const id2 = "b84a23c7-aecd-44a1-83f2-3b1378080c49";
		const id3 = "f7fc4029-868a-493f-a7e2-986ebabb2c5c";
		const unknown = "11111111-2222-3333-4444-555555555555";
		const findings = [makeFinding(id1, "financial", 1), makeFinding(id2, "legal", 1), makeFinding(id3, "market", 2)];

		const input = `Risks (finding ${id1}) conflict with \`${id2}\` and finding [${id3}] and bare ${id1}, leaving ${unknown} and (finding ${unknown}) intact.`;
		const resolved = resolveFindingUuidMentions(input, findings);

		expect(resolved).toBe(
			`Risks #1 conflict with #2 and finding #3 and bare #1, leaving ${unknown} and (finding ${unknown}) intact.`,
		);

		// Preserves markdown links, URL paths, and hyphenated compound IDs without partial corruption
		const edgeInput = `See [${id1}](https://example.com/items/${id2}) and token prefix-${id3}-v2.`;
		expect(resolveFindingUuidMentions(edgeInput, findings)).toBe(
			`See [#1](https://example.com/items/${id2}) and token prefix-${id3}-v2.`,
		);
	});

	it("handles null state, empty graph, threshold bands, vote matrix cell precedence, and tensionMap fallback", () => {
		const empty = computeEmergenceAnalytics(null, null);
		expect(empty.totalConnections).toBe(0);
		expect(empty.crossAgentConnectionRate).toBe(0);
		expect(empty.contradictionBand).toBe("deficit");
		expect(empty.challengeStatus).toBe("no_votes");
		expect(empty.meetsChallengeRule).toBe(false);
		expect(empty.roundMaturity).toEqual([]);
		expect(empty.agentMatrix).toEqual([]);
		expect(empty.thesisVoteMatrix).toEqual([]);
		expect(empty.strongestContradictions).toEqual([]);

		const f1 = makeFinding("11111111-1111-1111-1111-111111111111", "financial", 1, 0.9);
		const f2 = makeFinding("22222222-2222-2222-2222-222222222222", "legal", 3, 0.7);
		const f3 = makeFinding("33333333-3333-3333-3333-333333333333", "market", 2, 0.8);

		const syntheticState: TaskState = {
			taskId: "synth",
			prompt: "Synthetic",
			title: "Synthetic",
			selectedAgents: ["financial", "legal", "market", "management"],
			status: "completed",
			startedAt: "2026-03-14T17:00:00.000Z",
			completedAt: "2026-03-14T17:10:00.000Z",
			roundState: {
				round_number: 3,
				round_phase: "complete",
				agents_ready: [],
				started_at: "2026-03-14T17:00:00.000Z",
			},
			agents: [],
			findings: [f1, f2, f3],
			connections: [
				{
					id: "c-high",
					from_finding_id: f1.id,
					to_finding_id: f2.id,
					relationship: "contradicts",
					strength: 0.9,
					reasoning: `Conflict with (finding ${f1.id})`,
					created_by: "legal",
					round: 3,
					created_at: "2026-03-14T17:05:00.000Z",
				},
				{
					id: "c-high-2",
					from_finding_id: f2.id,
					to_finding_id: f3.id,
					relationship: "contradicts",
					strength: 0.6,
					reasoning: "Secondary conflict",
					created_by: "market",
					round: 2,
					created_at: "2026-03-14T17:04:00.000Z",
				},
				{
					id: "c-sup",
					from_finding_id: f1.id,
					to_finding_id: f3.id,
					relationship: "supports",
					strength: 0.8,
					reasoning: "Aligned",
					created_by: "financial",
					round: 2,
					created_at: "2026-03-14T17:03:00.000Z",
				},
			],
			theses: [
				{
					id: "th-1",
					title: "Thesis 1",
					thesis: "Body",
					evidence: [
						{ finding_id: f1.id, reasoning: "Primary", relevance: "primary" },
						{ finding_id: f2.id, reasoning: "Counter", relevance: "supporting" },
						{ finding_id: f3.id, reasoning: "Context", relevance: "contextual" },
					],
					connections_used: ["c-high"],
					confidence: 0.82,
					market_size: null,
					timing: null,
					risks: [],
					votes: [
						{ agent_id: "legal", vote: "challenge", reasoning: "Risky" },
						{ agent_id: "management", vote: "support", reasoning: "Solid" },
						{ agent_id: "financial", vote: "support", reasoning: "Author also voted" },
					],
					status: "validated",
					created_by: "financial",
					created_at: "2026-03-14T17:08:00.000Z",
				},
				{
					id: "th-2",
					title: "Thesis 2",
					thesis: "Body 2",
					evidence: [{ finding_id: f3.id, reasoning: "Market", relevance: "primary" }],
					connections_used: [],
					confidence: 0.75,
					market_size: null,
					timing: null,
					risks: [],
					votes: [],
					status: "proposed",
					created_by: "legal",
					created_at: "2026-03-14T17:09:00.000Z",
				},
			],
			activity: [],
		};

		const analytics = computeEmergenceAnalytics(syntheticState, null);
		expect(analytics.contradictionRatio).toBeCloseTo(2 / 3);
		expect(analytics.contradictionBand).toBe("high");
		expect(analytics.challengeVoteRatio).toBeCloseTo(1 / 3);
		expect(analytics.meetsChallengeRule).toBe(true);
		expect(analytics.challengeStatus).toBe("meets_rule");

		// Round maturity spans 1..3 and infers thesis rounds from max(evidence finding rounds)
		expect(analytics.roundMaturity).toHaveLength(3);
		expect(analytics.roundMaturity[0]).toMatchObject({ round: 1, findings: 1, cumulativeFindings: 1, theses: 0 });
		expect(analytics.roundMaturity[1]).toMatchObject({ round: 2, findings: 1, cumulativeFindings: 2, theses: 1 });
		expect(analytics.roundMaturity[2]).toMatchObject({ round: 3, findings: 1, cumulativeFindings: 3, theses: 1 });

		// Vote matrix precedence: voted > author > evidence > null
		const t1Row = analytics.thesisVoteMatrix[0];
		expect(t1Row.cells.financial).toBe("support");
		expect(t1Row.cells.legal).toBe("challenge");
		expect(t1Row.cells.market).toBe("evidence");
		expect(t1Row.cells.management).toBe("support");
		expect(t1Row.authoredBy).toBe("financial");
		expect(t1Row.evidenceAgents).toEqual(["financial", "legal", "market"]);

		const t2Row = analytics.thesisVoteMatrix[1];
		expect(t2Row.cells.legal).toBe("author");
		expect(t2Row.cells.market).toBe("evidence");
		expect(t2Row.cells.financial).toBeNull();
		expect(t2Row.cells.management).toBeNull();

		// Contradictions sorted by strength desc with UUIDs resolved
		expect(analytics.strongestContradictions.map((c) => c.id)).toEqual(["c-high", "c-high-2"]);
		expect(analytics.strongestContradictions[0].reasoning).toBe("Conflict with #1");
		expect(analytics.strongestContradictions[0].findingA.index).toBe(1);
		expect(analytics.strongestContradictions[0].findingB.index).toBe(2);

		// TensionMap fallback when connections are empty (uses enriched TensionEntry metadata when present)
		const noConnState: TaskState = { ...syntheticState, connections: [] };
		const fallbackSummary = {
			tensionMap: [
				{
					id: "tm-1",
					findingA: { id: f1.id, title: f1.title, agent: "financial", confidence: 0.9 },
					findingB: { id: f2.id, title: f2.title, agent: "legal", confidence: 0.7 },
					relationship: "contradicts" as const,
					reasoning: `Fallback tension on ${f2.id}`,
					strength: 0.93,
					round: 3,
					createdBy: "legal",
				},
				{
					id: "tm-2",
					findingA: { id: f2.id, title: f2.title, agent: "legal", confidence: 0.7 },
					findingB: { id: f3.id, title: f3.title, agent: "market", confidence: 0.8 },
					relationship: "contradicts" as const,
					reasoning: "Legacy tension without optional metadata",
				},
			],
		} as StructuredSummary;
		const fallbackAnalytics = computeEmergenceAnalytics(noConnState, fallbackSummary);
		expect(fallbackAnalytics.strongestContradictions).toHaveLength(2);
		expect(fallbackAnalytics.strongestContradictions[0]).toMatchObject({
			id: "tm-1",
			strength: 0.93,
			round: 3,
			createdBy: "legal",
			reasoning: "Fallback tension on #2",
		});
		expect(fallbackAnalytics.strongestContradictions[1]).toMatchObject({
			id: "tm-2",
			strength: 0.8,
			round: 0,
			createdBy: "legal",
		});

		// Summary-only fallback (state === null) derives vote counts and challenge rule status consistently
		const { summary: openaiSummary } = loadDemoRun("openai-acquisition");
		const summaryOnly = computeEmergenceAnalytics(null, openaiSummary);
		expect(summaryOnly.supportVotes).toBe(1);
		expect(summaryOnly.challengeVotes).toBe(4);
		expect(summaryOnly.totalVotes).toBe(5);
		expect(summaryOnly.challengeVoteRatio).toBeCloseTo(0.8);
		expect(summaryOnly.meetsChallengeRule).toBe(true);
		expect(summaryOnly.challengeStatus).toBe("strong_dissent");
	});

	it("validates exact telemetry across all 3 real bundled demo datasets", () => {
		const expected = [
			{
				slug: "openai-acquisition",
				findings: 27,
				connections: 39,
				crossAgentCount: 30,
				contradictionCount: 10,
				contradictionBand: "balanced",
				challengeVotes: 4,
				supportVotes: 1,
				challengeStatus: "strong_dissent",
				maxRound: 5,
				theses: 2,
			},
			{
				slug: "spacex-investment",
				findings: 31,
				connections: 39,
				crossAgentCount: 38,
				contradictionCount: 6,
				contradictionBand: "balanced",
				challengeVotes: 5,
				supportVotes: 2,
				challengeStatus: "strong_dissent",
				maxRound: 5,
				theses: 2,
			},
			{
				slug: "stripe-ipo",
				findings: 20,
				connections: 28,
				crossAgentCount: 26,
				contradictionCount: 4,
				contradictionBand: "deficit",
				challengeVotes: 9,
				supportVotes: 3,
				challengeStatus: "strong_dissent",
				maxRound: 4,
				theses: 3,
			},
		] as const;

		const rawUuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

		for (const item of expected) {
			const { state, summary } = loadDemoRun(item.slug);
			const analytics = computeEmergenceAnalytics(state, summary);

			expect(analytics.totalConnections).toBe(item.connections);
			expect(analytics.crossAgentCount).toBe(item.crossAgentCount);
			expect(analytics.crossAgentConnectionRate).toBeCloseTo(item.crossAgentCount / item.connections, 6);
			expect(analytics.crossAgentConnectionRate).toBeCloseTo(summary.stats.crossAgentConnectionRate, 6);

			expect(analytics.contradictionCount).toBe(item.contradictionCount);
			expect(analytics.contradictionRatio).toBeCloseTo(item.contradictionCount / item.connections, 6);
			expect(analytics.contradictionBand).toBe(item.contradictionBand);

			expect(analytics.challengeVotes).toBe(item.challengeVotes);
			expect(analytics.supportVotes).toBe(item.supportVotes);
			expect(analytics.totalVotes).toBe(item.challengeVotes + item.supportVotes);
			expect(analytics.meetsChallengeRule).toBe(true);
			expect(analytics.challengeStatus).toBe(item.challengeStatus);

			expect(analytics.roundMaturity).toHaveLength(item.maxRound);
			expect(analytics.roundMaturity.reduce((sum, r) => sum + r.findings, 0)).toBe(item.findings);
			expect(analytics.roundMaturity[item.maxRound - 1].cumulativeFindings).toBe(item.findings);
			expect(analytics.roundMaturity.reduce((sum, r) => sum + r.connections, 0)).toBe(item.connections);
			expect(analytics.roundMaturity.reduce((sum, r) => sum + r.contradictions, 0)).toBe(item.contradictionCount);
			expect(analytics.roundMaturity.reduce((sum, r) => sum + r.theses, 0)).toBe(item.theses);

			expect(analytics.agentMatrix).toHaveLength(5);
			expect(analytics.agentMatrix.reduce((sum, a) => sum + a.findings, 0)).toBe(item.findings);
			expect(analytics.agentMatrix.reduce((sum, a) => sum + a.connections, 0)).toBe(item.connections);

			expect(analytics.thesisVoteMatrix).toHaveLength(item.theses);
			expect(analytics.mostContestedTheses).toHaveLength(item.theses);
			for (let i = 1; i < analytics.mostContestedTheses.length; i++) {
				expect(analytics.mostContestedTheses[i - 1].challengeCount).toBeGreaterThanOrEqual(
					analytics.mostContestedTheses[i].challengeCount,
				);
			}

			expect(analytics.strongestContradictions).toHaveLength(item.contradictionCount);
			for (let i = 0; i < analytics.strongestContradictions.length; i++) {
				const c = analytics.strongestContradictions[i];
				expect(rawUuidRe.test(c.reasoning)).toBe(false);
				expect(c.findingA.index).toBeGreaterThan(0);
				expect(c.findingB.index).toBeGreaterThan(0);
				if (i > 0) {
					expect(analytics.strongestContradictions[i - 1].strength).toBeGreaterThanOrEqual(c.strength);
				}
			}
		}
	});
});
