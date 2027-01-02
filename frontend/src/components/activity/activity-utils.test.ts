import { describe, expect, it } from "vitest";
import type { ActivityEntry } from "../../lib/types";
import {
	cleanSummary,
	computeRoundStats,
	formatReplayOffset,
	getActionMeta,
	NOISE_ACTIONS,
	sortActivityEntriesNewestFirst,
} from "./activity-utils";

describe("activity-utils", () => {
	it("formats connection relationship arrows cleanly without concatenating 'to'", () => {
		expect(cleanSummary('⚡ "Pentagon Agreement" —contradicts→ "Valuation Outlook"')).toBe(
			'⚡ "Pentagon Agreement" — contradicts → "Valuation Outlook"',
		);
		expect(cleanSummary('"EU AI Act" —supports→ "Privacy Landscape"')).toBe(
			'"EU AI Act" — supports → "Privacy Landscape"',
		);
		expect(cleanSummary('"Compute Scale" —enables→ "Enterprise GTM"')).toBe(
			'"Compute Scale" — enables → "Enterprise GTM"',
		);
		expect(cleanSummary('"Regulatory Risk" —amplifies→ "Capex Burden"')).toBe(
			'"Regulatory Risk" — amplifies → "Capex Burden"',
		);
		// Only keep lightning indicator on contradicts links
		expect(cleanSummary('⚡ "EU AI Act" —supports→ "Privacy Landscape"')).toBe(
			'"EU AI Act" — supports → "Privacy Landscape"',
		);
		expect(cleanSummary('⚡ "Compute Scale" —enables→ "Enterprise GTM"')).toBe(
			'"Compute Scale" — enables → "Enterprise GTM"',
		);
		expect(cleanSummary('⚡ "Regulatory Risk" —amplifies→ "Capex Burden"')).toBe(
			'"Regulatory Risk" — amplifies → "Capex Burden"',
		);
		// Also normalizes already-concatenated inputs
		expect(cleanSummary('"A" —contradictsto "B"')).toBe('"A" — contradicts → "B"');
		expect(cleanSummary('"A" —supportsto "B"')).toBe('"A" — supports → "B"');
	});

	it("strips raw UUID prefixes, bracketed UUIDs, and redundant boilerplate", () => {
		const uuid = "f97c67f7-01d5-44a7-b5cf-ab7d905900ce";
		expect(cleanSummary(`${uuid}: Created finding: "Revenue Surge" [financial]`)).toBe('"Revenue Surge"');
		expect(cleanSummary(`Finding ${uuid} — Updated valuation model (confidence: 0.9)`)).toBe("Updated valuation model");
		expect(cleanSummary(`[${uuid}] Voted challenge on: High Burn Thesis`)).toBe("Challenged: High Burn Thesis");
		expect(cleanSummary(`Reacted to finding (id: ${uuid}) and flagged antitrust risk`)).toBe("Flagged antitrust risk");
		expect(cleanSummary("Marked round ready for round 4")).toBe("");
	});

	it("normalizes quoted thesis votes, filters noise actions, and truncates on word boundaries", () => {
		expect(cleanSummary('Voted "support" on thesis "OpenAI Enterprise Moat"')).toBe(
			"Supported: OpenAI Enterprise Moat",
		);
		expect(cleanSummary('Voted "challenge" on thesis "Valuation Overhang"')).toBe("Challenged: Valuation Overhang");

		expect(NOISE_ACTIONS.has("round_progress")).toBe(true);
		expect(NOISE_ACTIONS.has("find_tensions")).toBe(true);

		const longVote =
			'Voted "challenge" on thesis "Stripe\'s Strong Financials & Market Position Mandate an Imminent IPO, Contradicting its Current Private Status Strategy"';
		const truncated = cleanSummary(longVote);
		expect(truncated.startsWith("Challenged: Stripe's Strong Financials")).toBe(true);
		expect(truncated.endsWith("…")).toBe(true);
		expect(truncated.length).toBeLessThanOrEqual(121);
		// Cuts cleanly at a word boundary rather than slicing "Private" or "Status" mid-word
		expect(truncated).toBe(
			"Challenged: Stripe's Strong Financials & Market Position Mandate an Imminent IPO, Contradicting its Current Private…",
		);
	});

	it("formats replay elapsed offsets as +M:SS and handles edge cases", () => {
		const start = "2026-03-14T17:35:00.000Z";
		expect(formatReplayOffset("2026-03-14T17:35:00.000Z", start)).toBe("+0:00");
		expect(formatReplayOffset("2026-03-14T17:39:06.000Z", start)).toBe("+4:06");
		expect(formatReplayOffset("2026-03-14T18:36:05.000Z", start)).toBe("+61:05");
		// Clock skew before start clamps to +0:00
		expect(formatReplayOffset("2026-03-14T17:34:55.000Z", start)).toBe("+0:00");
		expect(formatReplayOffset("invalid-date", start)).toBe("");
		expect(formatReplayOffset(start, "invalid-date")).toBe("");
	});

	it("computes round stats and resolves action metadata with fallback", () => {
		const entries: ActivityEntry[] = [
			{
				id: 1,
				agent_id: "financial",
				round: 1,
				action: "write_finding",
				summary: "A",
				created_at: "2026-03-14T17:35:00Z",
			},
			{
				id: 2,
				agent_id: "legal",
				round: 1,
				action: "create_connection",
				summary: "B",
				created_at: "2026-03-14T17:35:01Z",
			},
			{
				id: 3,
				agent_id: "market",
				round: 1,
				action: "react_to_finding",
				summary: "C",
				created_at: "2026-03-14T17:35:02Z",
			},
			{ id: 4, agent_id: "legal", round: 1, action: "create_thesis", summary: "D", created_at: "2026-03-14T17:35:03Z" },
			{ id: 5, agent_id: "market", round: 1, action: "web_search", summary: "E", created_at: "2026-03-14T17:35:04Z" },
		];

		expect(computeRoundStats(entries)).toEqual({ findings: 1, connections: 1, reactions: 1, theses: 1 });
		expect(getActionMeta("create_thesis").verb).toBe("Thesis");
		expect(getActionMeta("thesis_challenge")).toEqual({
			icon: "⚡",
			verb: "Challenge",
			category: "synthesis",
			accent: "text-error",
		});
		expect(getActionMeta("custom_tool_step").verb).toBe("custom tool step");
	});

	it("orders same-millisecond activity entries newest-first for both DB and synthetic replay IDs", () => {
		const ts = "2026-03-14T17:44:38.691Z";
		const dbEntries: ActivityEntry[] = [
			{ id: 10, agent_id: "legal", round: 3, action: "write_finding", summary: "Older", created_at: ts },
			{ id: 11, agent_id: "legal", round: 3, action: "vote_on_thesis", summary: "Newer", created_at: ts },
		];
		expect(sortActivityEntriesNewestFirst(dbEntries).map((e) => e.id)).toEqual([11, 10]);

		// Synthetic replay IDs are -(sequenceIndex + 1), so -629 occurred after -628
		const replayEntries: ActivityEntry[] = [
			{ id: -628, agent_id: "legal", round: 3, action: "vote_on_thesis", summary: "Older", created_at: ts },
			{ id: -629, agent_id: "legal", round: 3, action: "create_connection", summary: "Newer", created_at: ts },
		];
		expect(sortActivityEntriesNewestFirst(replayEntries).map((e) => e.id)).toEqual([-629, -628]);

		const mixedTimes: ActivityEntry[] = [
			{
				id: 1,
				agent_id: "legal",
				round: 1,
				action: "write_finding",
				summary: "Oldest",
				created_at: "2026-03-14T17:40:00.000Z",
			},
			{
				id: 3,
				agent_id: "legal",
				round: 1,
				action: "write_finding",
				summary: "Newest",
				created_at: "2026-03-14T17:45:00.000Z",
			},
			{
				id: 2,
				agent_id: "legal",
				round: 1,
				action: "write_finding",
				summary: "Middle",
				created_at: "2026-03-14T17:42:00.000Z",
			},
		];
		expect(sortActivityEntriesNewestFirst(mixedTimes).map((e) => e.id)).toEqual([3, 2, 1]);
	});

	it("supports untruncated tooltip cleaning that strips UUIDs and normalizes relationship phrasing without cutting off", () => {
		const uuidA = "11111111-1111-1111-1111-111111111111";
		const uuidB = "22222222-2222-2222-2222-222222222222";
		const longRaw = `${uuidA}: ⚡ "Annualized Enterprise Revenue Expansion Past $25B Across Global Regions"\n—contradictsto "Ongoing Multi-Jurisdiction Copyright Litigation and Antitrust Review Overhang (${uuidB})" [legal]`;

		const fullTooltip = cleanSummary(longRaw, { truncate: false });
		expect(fullTooltip.length).toBeGreaterThan(120);
		expect(fullTooltip.endsWith("…")).toBe(false);
		expect(fullTooltip).not.toContain(uuidA);
		expect(fullTooltip).not.toContain(uuidB);
		expect(fullTooltip).not.toContain("\n");
		expect(fullTooltip).toBe(
			'⚡ "Annualized Enterprise Revenue Expansion Past $25B Across Global Regions" — contradicts → "Ongoing Multi-Jurisdiction Copyright Litigation and Antitrust Review Overhang"',
		);

		const truncatedDefault = cleanSummary(longRaw);
		expect(truncatedDefault.length).toBeLessThanOrEqual(121);
		expect(truncatedDefault.endsWith("…")).toBe(true);
		expect(truncatedDefault).not.toContain(uuidA);
		expect(truncatedDefault).not.toContain(uuidB);
	});
});
