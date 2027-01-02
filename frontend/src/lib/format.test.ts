import { describe, expect, it } from "vitest";
import {
	formatClockMs,
	formatDuration,
	formatSourceDisplayTitle,
	getDisplayThesisStatus,
	humanizeToken,
	isSafeHttpUrl,
	normalizeSafeHttpUrl,
	pct,
	pctLabel,
	roundName,
	timeAgo,
	truncateExcerpt,
} from "./format";

describe("format", () => {
	const BASE = Date.parse("2026-03-14T18:00:00.000Z");

	it("formats timeAgo across seconds, minutes, hours, days, months, and dates", () => {
		expect(timeAgo("2026-03-14T17:59:58.000Z", BASE)).toBe("just now");
		expect(timeAgo("2026-03-14T17:59:30.000Z", BASE)).toBe("30s ago");
		expect(timeAgo("2026-03-14T17:45:00.000Z", BASE)).toBe("15m ago");
		expect(timeAgo("2026-03-14T12:00:00.000Z", BASE)).toBe("6h ago");
		expect(timeAgo("2026-03-04T18:00:00.000Z", BASE)).toBe("10d ago");
		expect(timeAgo("2025-12-14T18:00:00.000Z", BASE)).toBe("3mo ago");
		expect(timeAgo("2024-01-10T18:00:00.000Z", BASE)).toContain("2024");
		expect(timeAgo("invalid-date", BASE)).toBe("");
	});

	it("formats durations cleanly", () => {
		expect(formatDuration("2026-03-14T17:35:00.000Z", "2026-03-14T17:35:42.000Z")).toBe("42s");
		expect(formatDuration("2026-03-14T17:35:24.816Z", "2026-03-14T17:50:06.209Z")).toBe("14m 41s");
		expect(formatDuration("2026-03-14T17:00:00.000Z", "2026-03-14T18:05:00.000Z")).toBe("1h 5m");
		expect(formatDuration(null, "2026-03-14T18:00:00.000Z")).toBe("");
		expect(formatDuration("2026-03-14T18:05:00.000Z", "2026-03-14T18:00:00.000Z")).toBe("");
	});

	it("formats round names and clock ms with non-finite and negative guards", () => {
		expect(roundName(3)).toBe("Round 3");
		expect(formatClockMs(0)).toBe("0:00");
		expect(formatClockMs(-500)).toBe("0:00");
		expect(formatClockMs(Number.NaN)).toBe("0:00");
		expect(formatClockMs(Number.POSITIVE_INFINITY)).toBe("0:00");
		expect(formatClockMs(Number.NEGATIVE_INFINITY)).toBe("0:00");
		expect(formatClockMs(999)).toBe("0:00");
		expect(formatClockMs(65_000)).toBe("1:05");
	});

	it("computes clamped integer percentages with pct() and pctLabel()", () => {
		expect(pct(0)).toBe(0);
		expect(pct(0.846)).toBe(85);
		expect(pct(1)).toBe(100);
		expect(pct(-0.25)).toBe(0);
		expect(pct(1.75)).toBe(100);
		expect(pct(Number.NaN)).toBe(0);
		expect(pct(Number.POSITIVE_INFINITY)).toBe(0);
		expect(pctLabel(0.846)).toBe("85%");
		expect(pctLabel(Number.NaN)).toBe("0%");
	});

	it("validates safe http/https URLs strictly with isSafeHttpUrl() and normalizeSafeHttpUrl()", () => {
		expect(isSafeHttpUrl("https://example.com/report?id=1")).toBe(true);
		expect(isSafeHttpUrl("  http://sec.example.com/filing  ")).toBe(true);
		expect(normalizeSafeHttpUrl("  https://example.com/report?id=1  ")).toBe("https://example.com/report?id=1");
		expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
		expect(isSafeHttpUrl("vbscript:msgbox(1)")).toBe(false);
		expect(isSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
		expect(isSafeHttpUrl("file:///etc/passwd")).toBe(false);
		expect(isSafeHttpUrl("https://")).toBe(false);
		expect(isSafeHttpUrl("https://[")).toBe(false);
		expect(isSafeHttpUrl("/relative/path")).toBe(false);
		expect(isSafeHttpUrl("")).toBe(false);
		expect(isSafeHttpUrl(undefined)).toBe(false);
		expect(isSafeHttpUrl(null)).toBe(false);

		// Rejects ASCII control characters that WHATWG URL() would otherwise strip silently
		expect(isSafeHttpUrl("java\tscript:alert(1)")).toBe(false);
		expect(isSafeHttpUrl("https://example.com/a\tb")).toBe(false);
		expect(isSafeHttpUrl("https://example.com/a\rb")).toBe(false);
		expect(isSafeHttpUrl("https://example.com/a\nb")).toBe(false);
		expect(isSafeHttpUrl("https://example.com/a\0b")).toBe(false);
		expect(isSafeHttpUrl("https://example.com/a\x7fb")).toBe(false);
		expect(normalizeSafeHttpUrl("https://example.com/\r\nSet-Cookie:x=1")).toBeUndefined();
		expect(normalizeSafeHttpUrl(null)).toBeUndefined();
		expect(normalizeSafeHttpUrl(undefined)).toBeUndefined();
	});

	it("truncates excerpts cleanly at word boundaries with ellipsis", () => {
		expect(truncateExcerpt("Short sentence.", 50)).toBe("Short sentence.");
		expect(truncateExcerpt("The FAA issued a Safety Alert for Starship launches in March 2026.", 34)).toBe(
			"The FAA issued a Safety Alert for…",
		);
		expect(truncateExcerpt("A very long sentence, with trailing comma here and more text.", 22)).toBe(
			"A very long sentence…",
		);
	});

	it("humanizes snake_case tokens without mangling URLs or punctuation", () => {
		expect(humanizeToken("near_term to medium_term", { capitalize: true })).toBe("Near-term to medium-term");
		expect(humanizeToken("near_term", { capitalize: false })).toBe("near-term");
		expect(humanizeToken("long_term")).toBe("long-term");
		expect(humanizeToken("short_term")).toBe("short-term");
		expect(humanizeToken("cross_agent")).toBe("cross-agent");
		expect(humanizeToken("PCI_DSS")).toBe("PCI-DSS");
		expect(humanizeToken("regulatory_compliance")).toBe("regulatory compliance");
		expect(humanizeToken("  regulatory_compliance  ", { capitalize: true })).toBe("Regulatory compliance");
		expect(humanizeToken("See https://example.com/near_term_report for (near_term), outlook.")).toBe(
			"See https://example.com/near_term_report for (near-term), outlook.",
		);
		expect(humanizeToken("   ")).toBe("");
	});

	it("derives contested display status for challenged proposed theses only", () => {
		expect(
			getDisplayThesisStatus({
				status: "proposed",
				votes: [{ agent_id: "legal", vote: "challenge", reasoning: "Litigation overhang" }],
			}),
		).toBe("contested");
		expect(
			getDisplayThesisStatus({
				status: "proposed",
				votes: [{ agent_id: "financial", vote: "support", reasoning: "Strong margins" }],
			}),
		).toBe("proposed");
		expect(getDisplayThesisStatus({ status: "proposed", votes: [] })).toBe("proposed");
		expect(
			getDisplayThesisStatus({
				status: "validated",
				votes: [{ agent_id: "legal", vote: "challenge", reasoning: "Residual risk" }],
			}),
		).toBe("validated");
		expect(
			getDisplayThesisStatus({
				status: "refined",
				votes: [{ agent_id: "legal", vote: "challenge", reasoning: "Residual risk" }],
			}),
		).toBe("refined");
	});

	it("formats source display titles with readable path snippets when title is missing or bare hostname", () => {
		expect(
			formatSourceDisplayTitle("Stripe Annual Letter 2025", "https://stripe.example.com/newsroom/annual-letter-2025"),
		).toBe("Stripe Annual Letter 2025");
		expect(
			formatSourceDisplayTitle("stripe.example.com", "https://stripe.example.com/newsroom/annual-letter-2025"),
		).toBe("stripe.example.com/newsroom/annual-letter-2025");
		expect(
			formatSourceDisplayTitle(
				"stripe.example.com",
				"https://support.stripe.example.com/questions/stripe-user-terms-update",
			),
		).toBe("support.stripe.example.com/questions/stripe-user-terms-update");
		expect(formatSourceDisplayTitle("www.stripe.example.com", "https://stripe.example.com/legal/dpa/")).toBe(
			"stripe.example.com/legal/dpa",
		);
		expect(formatSourceDisplayTitle(undefined, "https://docs.stripe.example.com/security")).toBe(
			"docs.stripe.example.com/security",
		);
		expect(formatSourceDisplayTitle("", "https://www.stripe.example.com/")).toBe("stripe.example.com");
		expect(formatSourceDisplayTitle("syndikos.example.com", "https://syndikos.example.com/news/93")).toBe(
			"syndikos.example.com/news/93",
		);
		expect(
			formatSourceDisplayTitle(
				"payments.example.com",
				"https://www.payments.example.com/news/stripe-valued-at-159b/812883/",
			),
		).toBe("payments.example.com/news/stripe-valued-at-159b");
		expect(
			formatSourceDisplayTitle(
				"blog.example.com",
				"https://www.blog.example.com/blog/stripes-strategic-shift/8eb47469eae46f61d17cf4d21028e45c",
			),
		).toBe("blog.example.com/blog/stripes-strategic-shift");
		expect(
			formatSourceDisplayTitle(
				"news.example.com",
				"https://m.news.example.com/news/international/us/stripe-growth-update/articleshow/117437870.cms",
			),
		).toBe("m.news.example.com/…/stripe-growth-update");
		expect(
			formatSourceDisplayTitle(
				"guardian.example.com",
				"https://www.guardian.example.com/technology/2026/feb/27/openai-110-billion-funding-round",
			),
		).toBe("guardian.example.com/…/openai-110-billion-funding-round");
		expect(formatSourceDisplayTitle(undefined, "https://example.com/reports/Q1%202026")).toBe(
			"example.com/reports/Q1 2026",
		);
		expect(formatSourceDisplayTitle(undefined, "https://example.com/reports/%E0%A4%A")).toBe(
			"example.com/reports/%E0%A4%A",
		);
		expect(formatSourceDisplayTitle("com", "https://stripe.example.com/legal/dpa")).toBe("com");
		expect(formatSourceDisplayTitle("Custom Label", "not-a-url")).toBe("Custom Label");
		expect(formatSourceDisplayTitle(undefined, "not-a-url")).toBe("not-a-url");
	});
});
