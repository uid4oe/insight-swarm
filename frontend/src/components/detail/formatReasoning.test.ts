import { describe, expect, it } from "vitest";
import { buildFindingIndexMap } from "../../lib/emergence-analytics";
import type { Finding } from "../../lib/types";
import { cleanEvidenceReasoning, cleanExcerpt, isDescriptionPrefix, repairTruncatedText } from "./formatReasoning";

function makeFinding(overrides: Partial<Finding> = {}): Finding {
	return {
		id: "3891d51a-aa85-426b-8b6f-41fee20cc4f3",
		agent_id: "management",
		round: 1,
		category: "financials",
		title: "OpenAI Projected Revenue Growth and Significant Losses (March 2026)",
		description:
			"OpenAI is projected to reach an annualized revenue of $25 billion by February 2026, with further projections of $30 billion for 2026 and $62 billion for 2027. Operating losses remain substantial.",
		confidence: 0.85,
		tags: [],
		references: [],
		parent_finding_id: null,
		created_at: "2026-03-07T00:00:00.000Z",
		...overrides,
	};
}

describe("formatReasoning", () => {
	it("replaces mid-word truncated evidence slices with clean sentence excerpts from finding.description", () => {
		const finding = makeFinding();
		const truncated =
			'[management] "OpenAI Projected Revenue Growth and Significant Losses (March 2026)" — OpenAI is projected to reach an annualized revenue of $25 billion by February 2026, with further projections of $30 billion for 2026 and $62 billion f';

		const cleaned = cleanEvidenceReasoning(truncated, finding, [finding]);
		expect(cleaned).not.toContain("[management]");
		expect(cleaned).not.toMatch(/billion f$/);
		expect(cleaned).toContain("$62 billion for 2027.");
		expect(isDescriptionPrefix(truncated, finding)).toBe(true);
	});

	it("repairs mid-word truncated strings cleanly even without a matching finding description", () => {
		const raw =
			"OpenAI has recently navigated significant regulatory and legal developments, including amendments to its Department of War agreement (March 2, 2026) t";
		const repaired = repairTruncatedText(raw);
		expect(repaired).toBe(
			"OpenAI has recently navigated significant regulatory and legal developments, including amendments to its Department of War agreement (March 2, 2026)…",
		);
	});

	it("repairs trailing comma or whitespace truncation with clean ellipsis", () => {
		const raw =
			"OpenAI has experienced recent operational issues, including partial system degradation on March 6, 2026, leading to intermittent connectivity issues, ";
		expect(repairTruncatedText(raw)).toBe(
			"OpenAI has experienced recent operational issues, including partial system degradation on March 6, 2026, leading to intermittent connectivity issues…",
		);
	});

	it("resolves raw finding UUIDs to concise finding numbers", () => {
		const finding = makeFinding();
		const cleaned = cleanEvidenceReasoning(
			"Directly contradicts 3891d51a-aa85-426b-8b6f-41fee20cc4f3 on unit economics.",
			undefined,
			[finding],
		);
		expect(cleaned).toBe("Directly contradicts #1 on unit economics.");
	});

	it("produces identical output using a prebuilt findingIndexMap without rebuilding from allFindings", () => {
		const other = makeFinding({
			id: "8a1c7f10-1234-4abc-9def-0123456789ab",
			title: "Referenced Finding",
		});
		const finding = makeFinding({
			description:
				"Directly extends 8a1c7f10-1234-4abc-9def-0123456789ab with updated revenue guidance and enterprise margin projections across 2026 and 2027.",
		});
		const allFindings = [finding, other];
		const prebuiltMap = buildFindingIndexMap(allFindings);
		const truncated =
			'[management] "OpenAI Projected Revenue Growth and Significant Losses (March 2026)" — Directly extends 8a1c7f10-1234-4abc-9def-0123456789ab with updated revenue guidance and enterprise margin p';

		const expected = cleanEvidenceReasoning(truncated, finding, allFindings);
		const withMap = cleanEvidenceReasoning(truncated, finding, allFindings, prebuiltMap);
		const withMapOnly = cleanEvidenceReasoning(truncated, finding, [], prebuiltMap);

		expect(withMap).toBe(expected);
		expect(withMapOnly).toBe(expected);
		expect(withMap).toContain("#2");
		expect(withMap).not.toContain(other.id);
	});

	it("preserves short complete custom reasoning untouched", () => {
		expect(repairTruncatedText("Confirms accelerating enterprise monetization.")).toBe(
			"Confirms accelerating enterprise monetization.",
		);
		expect(cleanExcerpt("Short complete summary.", 200)).toBe("Short complete summary.");
	});

	it("does not split excerpts mid-sentence on abbreviations like U.S. or Inc.", () => {
		const text =
			"Stripe holds a global share of 29%, positioning it as the second-largest player globally. In the U.S. market, enterprise adoption continues expanding rapidly across Fortune 500 customers and platforms.";
		expect(cleanExcerpt(text, 120)).toBe(
			"Stripe holds a global share of 29%, positioning it as the second-largest player globally.",
		);

		const singleSentence =
			"SpaceX completed 134 orbital launches as of early 2026, accounting for approximately 80% of U.S. orbital payload mass launched globally across commercial and government customers.";
		const excerpt = cleanExcerpt(singleSentence, 120);
		expect(excerpt).not.toMatch(/of U\.S\.$/);
		expect(excerpt.endsWith("…")).toBe(true);
	});
});
