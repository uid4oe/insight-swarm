import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type AnalysisExportPayload,
	buildAnalysisExportJson,
	buildExecutiveBriefMarkdown,
	downloadTextFile,
	sanitizeDownloadFilename,
	slugifyFilename,
} from "./export-brief";
import type { StructuredSummary, TaskState } from "./types";

const DEMO_DIR = resolve(process.cwd(), "frontend/public/demo-runs");

function loadDemoRun(slug: string): { state: TaskState; summary: StructuredSummary } {
	const state = JSON.parse(readFileSync(resolve(DEMO_DIR, slug, "snapshot.json"), "utf8")) as TaskState;
	const rawSummary = JSON.parse(readFileSync(resolve(DEMO_DIR, slug, "summary.json"), "utf8")) as {
		summary?: StructuredSummary;
	} & Partial<StructuredSummary>;
	return { state, summary: (rawSummary.summary ?? rawSummary) as StructuredSummary };
}

describe("export-brief", () => {
	it("slugifies arbitrary titles into safe filenames with fallback and guards Windows reserved names", () => {
		expect(slugifyFilename("Due diligence on acquiring OpenAI!")).toBe("due-diligence-on-acquiring-openai");
		expect(slugifyFilename("   SpaceX — Series B / IPO (2026)  ")).toBe("spacex-series-b-ipo-2026");
		expect(slugifyFilename("!!!")).toBe("insight-swarm-analysis");
		expect(slugifyFilename("a".repeat(90)).length).toBeLessThanOrEqual(64);

		for (const reserved of ["CON", "prn", "AUX", "nul", "com1", "COM9", "lpt1", "LPT9"]) {
			expect(slugifyFilename(reserved)).toBe(`analysis-${reserved.toLowerCase()}`);
		}
		expect(slugifyFilename("com10")).toBe("com10");
	});

	it("sanitizes download filenames against traversal, control chars, Windows reserved chars, and empty fallbacks", () => {
		expect(sanitizeDownloadFilename("executive-brief.md")).toBe("executive-brief.md");
		expect(sanitizeDownloadFilename("  ../dir\\sub/my:brief\r\n<1>?*.md..  ")).toBe("dirsubmybrief1.md");
		expect(sanitizeDownloadFilename("report\0\t\x1f\x7f.json")).toBe("report.json");
		expect(sanitizeDownloadFilename("CON.md")).toBe("analysis-CON.md");
		expect(sanitizeDownloadFilename("nul")).toBe("analysis-nul");
		expect(sanitizeDownloadFilename("   ...   ")).toBe("export.txt");
		expect(sanitizeDownloadFilename('/\\<>:"|?*')).toBe("export.txt");
		expect(sanitizeDownloadFilename("")).toBe("export.txt");
	});

	it("builds a complete executive Markdown dossier with zero raw finding UUIDs on real demo data", () => {
		const { state, summary } = loadDemoRun("openai-acquisition");
		const md = buildExecutiveBriefMarkdown(state, summary);

		expect(md).toContain(`# ${state.title}`);
		expect(md).toContain("## Executive Verdict");
		expect(md).toContain(summary.headline);
		expect(md).toContain("## Emergence & Debate Telemetry");
		expect(md).toContain("Cross-Agent Connection Rate");
		expect(md).toContain("Challenge Vote Ratio");
		expect(md).toContain("Contradiction Ratio");
		expect(md).toContain("30%");
		expect(md).toContain("## Synthesized Theses");
		expect(md).toContain("### T1:");
		expect(md).toContain("### T2:");
		expect(md).toContain("#### Evidence Chain");
		expect(md).toContain("#### Agent Votes");
		expect(md).toContain("## Thesis × Agent Vote Matrix");
		expect(md).toContain("| Thesis | Financial | Operational | Legal | Market | Management | Tally |");
		expect(md).toContain("## Strongest Contradictions");
		expect(md).toContain("## Risk Matrix");
		expect(md).toContain("## Prioritized Next Steps");
		expect(md).toContain("## Blind Spots");
		expect(md).toContain("## Key Sources");

		// Ensure no finding UUIDs leak into contradiction or evidence prose
		for (const f of state.findings) {
			expect(md).not.toContain(f.id);
		}
	});

	it("falls back gracefully when summary is null", () => {
		const { state } = loadDemoRun("stripe-ipo");
		const md = buildExecutiveBriefMarkdown(state, null);

		expect(md).toContain(`# ${state.title}`);
		expect(md).toContain("## Executive Verdict");
		expect(md).toContain("Lead Thesis");
		expect(md).toContain("## Emergence & Debate Telemetry");
		expect(md).toContain("## Synthesized Theses");
		expect(md).toContain("## Thesis × Agent Vote Matrix");
		expect(md).toContain("## Strongest Contradictions");
		expect(md).toContain("## Risk Matrix");
		expect(md).toContain("## Prioritized Next Steps");
		expect(md).toContain("## Blind Spots");
		expect(md).toContain("## Key Sources");
		// Finding references still populate Key Sources even without summary
		expect(md).toContain("cited by");
	});

	it("builds a versioned schema v1 JSON export payload", () => {
		const { state, summary } = loadDemoRun("spacex-investment");
		const rawJson = buildAnalysisExportJson(state, summary);
		const parsed = JSON.parse(rawJson) as AnalysisExportPayload;

		expect(parsed.schemaVersion).toBe(1);
		expect(Number.isNaN(Date.parse(parsed.exportedAt))).toBe(false);
		expect(parsed.task.taskId).toBe(state.taskId);
		expect(parsed.emergence.crossAgentCount).toBe(38);
		expect(parsed.emergence.totalConnections).toBe(39);
		expect(parsed.summary?.headline).toBe(summary.headline);
		expect(parsed.graph.findings).toHaveLength(31);
		expect(parsed.graph.connections).toHaveLength(39);
		expect(parsed.graph.theses).toHaveLength(2);
	});

	it("escapes pipes and newlines in Markdown table cells/headers and sanitizes reference links", () => {
		const { state } = loadDemoRun("stripe-ipo");
		const mutated: TaskState = {
			...state,
			agentMeta: [
				...(state.agentMeta ?? []),
				{ id: "agent_pipe", label: "Risk | Tax", color: "#38bdf8", description: "Custom" },
			],
			findings: [
				...state.findings,
				{
					...state.findings[0],
					id: "99999999-9999-9999-9999-999999999999",
					agent_id: "agent_pipe",
					references: [
						{ title: "Filing [Q1]", url: "https://example.com/doc (1)" },
						{ title: "Unsafe Link", url: "javascript:alert(1)" },
					],
				},
			],
			theses: [
				{
					...state.theses[0],
					title: "Growth | Margin\nTradeoff",
				},
			],
		};

		const md = buildExecutiveBriefMarkdown(mutated, null);
		expect(md).toContain("Risk \\| Tax");
		expect(md).toContain("| T1: Growth \\| Margin Tradeoff |");
		expect(md).toContain("[Filing \\[Q1\\]](https://example.com/doc%20%281%29)");
		expect(md).not.toContain("javascript:alert(1)");
	});

	it("sanitizes multi-line title/prompt, resolves UUIDs in risk titles and next steps, uses short labels in blind spots, and handles empty selectedAgents", () => {
		const { state, summary } = loadDemoRun("openai-acquisition");
		const targetFindingId = state.findings[0].id;
		const mutatedState: TaskState = {
			...state,
			title: "Line 1 Title\n## Injected Heading",
			prompt: "Analyze target\n- injected bullet",
			selectedAgents: [],
		};
		const mutatedSummary: StructuredSummary = {
			...summary,
			riskMatrix: [
				{
					title: `Exposure linked to ${targetFindingId}`,
					severity: "high",
					source: "challenge_vote",
					description: `Detailed impact for (${targetFindingId})`,
					relatedFindingIds: [targetFindingId],
				},
			],
			recommendations: [
				{
					action: `Audit covenant in ${targetFindingId}`,
					priority: "high",
					reasoning: `Follow up on ${targetFindingId}`,
				},
			],
			blindSpots: [],
			tagOverlap: {
				sharedTags: [],
				blindSpotTags: [{ tag: "governance", agent: "financial", findingCount: 3 }],
			},
		};

		const md = buildExecutiveBriefMarkdown(mutatedState, mutatedSummary);
		expect(md).toContain("# Line 1 Title ## Injected Heading\n");
		expect(md).toContain("- **Prompt:** Analyze target - injected bullet\n");
		expect(md).toContain("**[HIGH] Exposure linked to #1**");
		expect(md).toContain("**[HIGH] Audit covenant in #1**");
		expect(md).not.toContain(targetFindingId);
		expect(md).toContain("covered exclusively by Financial (3 findings)");
		expect(md).not.toContain("covered exclusively by FINANCIAL");

		const parsed = JSON.parse(buildAnalysisExportJson(mutatedState, mutatedSummary)) as AnalysisExportPayload;
		expect(parsed.task.selectedAgents).toEqual(["financial", "operational", "legal", "market", "management"]);
	});

	it("drops unsafe URLs even when source title is blank and encodes angle brackets", () => {
		const { state, summary } = loadDemoRun("openai-acquisition");
		const mutatedSummary: StructuredSummary = {
			...summary,
			sources: [
				{ title: "", url: "javascript:alert(1)", citedBy: ["financial"] },
				{ title: "Report [Q1]\\", url: "https://example.com/a<b)c>d", citedBy: ["legal"] },
			],
		};
		const md = buildExecutiveBriefMarkdown({ ...state, findings: [] }, mutatedSummary);
		expect(md).not.toContain("javascript:alert(1)");
		expect(md).toContain("[Report \\[Q1\\]\\\\](https://example.com/a%3Cb%29c%3Ed)");
	});

	it("exports valid Markdown with 'No links' contradiction assessment on an empty TaskState", () => {
		const emptyState: TaskState = {
			taskId: "empty-run",
			prompt: "Assess market opportunity",
			title: "",
			selectedAgents: [],
			status: "running",
			startedAt: null,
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

		const md = buildExecutiveBriefMarkdown(emptyState, null);
		expect(md).toContain("# Assess market opportunity");
		expect(md).toContain("- **Specialist Agents (0):** None");
		expect(md).toContain("| Contradiction Ratio | 0% (0/0) | No links (target 15%–50%) |");
		expect(md).not.toContain("Band: deficit");
		expect(md).toContain("No investment theses were synthesized in this analysis.\n\n## Strongest Contradictions");
		expect(md).toContain("No direct contradictions were recorded in the knowledge graph.");
		expect(md).toContain("No explicit risk items recorded.");
		expect(md).toContain("No analytical blind spots recorded.");
		expect(md).toContain("No external references recorded.");
	});

	it("exports contested thesis display status, humanized market_size/timing, and newline-sanitized titles", () => {
		const { state, summary } = loadDemoRun("openai-acquisition");
		const demoMd = buildExecutiveBriefMarkdown(state, summary);
		expect(demoMd).toContain("**Status:** contested");
		expect(demoMd).not.toContain("**Status:** proposed");
		expect(demoMd).toContain("**Timing:** near-term to medium-term");
		expect(demoMd).not.toContain("near_term");

		const customState: TaskState = {
			...state,
			findings: [
				{
					...state.findings[0],
					id: "11111111-1111-1111-1111-111111111111",
					title: "Revenue\nSurge\r\nOutlook",
					parent_finding_id: null,
				},
				{
					...state.findings[1],
					id: "22222222-2222-2222-2222-222222222222",
					title: "Antitrust\nOverhang",
					parent_finding_id: "11111111-1111-1111-1111-111111111111",
				},
			],
			connections: [
				{
					id: "c-newline",
					from_finding_id: "22222222-2222-2222-2222-222222222222",
					to_finding_id: "11111111-1111-1111-1111-111111111111",
					relationship: "contradicts",
					strength: 0.9,
					reasoning: "Direct tension",
					created_by: "legal",
					round: 2,
					created_at: "2026-03-14T17:40:00Z",
				},
			],
			theses: [
				{
					id: "th-contested",
					title: "Contested Thesis",
					thesis: "Proposed thesis with challenge vote",
					evidence: [
						{
							finding_id: "22222222-2222-2222-2222-222222222222",
							reasoning: "Primary evidence",
							relevance: "primary",
						},
					],
					connections_used: ["c-newline"],
					confidence: 0.8,
					market_size: "global_enterprise_ai\nmarket_opportunity",
					timing: "near_term to\nlong_term",
					risks: [],
					votes: [{ agent_id: "legal", vote: "challenge", reasoning: "Unresolved exposure" }],
					status: "proposed",
					created_by: "financial",
					created_at: "2026-03-14T17:45:00Z",
				},
				{
					id: "th-proposed",
					title: "Unchallenged Thesis",
					thesis: "Proposed thesis with support only",
					evidence: [],
					connections_used: [],
					confidence: 0.7,
					market_size: null,
					timing: null,
					risks: [],
					votes: [{ agent_id: "financial", vote: "support", reasoning: "Aligned" }],
					status: "proposed",
					created_by: "financial",
					created_at: "2026-03-14T17:46:00Z",
				},
			],
		};

		const customSummary: StructuredSummary = {
			...summary,
			blindSpots: [
				{
					topic: "Cross_border\nData Governance",
					coveredBy: ["legal"],
					missedBy: ["financial"],
					impact: "Affects enterprise rollout.",
				},
			],
		};

		const md = buildExecutiveBriefMarkdown(customState, customSummary);
		expect(md).toContain("### T1: Contested Thesis");
		expect(md).toContain("**Status:** contested");
		expect(md).toContain("### T2: Unchallenged Thesis");
		expect(md).toContain("**Status:** proposed");
		expect(md).toContain(
			"**Market Size:** global enterprise ai market opportunity · **Timing:** near-term to long-term",
		);
		expect(md).toContain("- **[PRIMARY] #2 Antitrust Overhang**");
		expect(md).toContain("*Reaction lineage:* ← #1 Revenue Surge Outlook");
		expect(md).toContain("- **#2 Antitrust Overhang**");
		expect(md).toContain("vs **#1 Revenue Surge Outlook**");
		expect(md).toContain("- **Cross_border Data Governance** (covered by Legal; missed by Financial)");
	});

	it("sanitizes multi-line inline Markdown fields and trims/deduplicates source URLs before export", () => {
		const { state, summary } = loadDemoRun("openai-acquisition");
		const f1 = state.findings[0];
		const f2 = state.findings[1];
		const mutatedState: TaskState = {
			...state,
			findings: [
				{
					...f1,
					agent_id: "financial",
					references: [
						{ title: "SEC 10-K\nFiling", url: "https://example.com/filing" },
						{ title: "Control URL", url: "https://example.com/\r\nbad" },
						{ title: "VBScript", url: "vbscript:msgbox(1)" },
					],
				},
				{ ...f2, agent_id: "legal", references: [] },
			],
			connections: [
				{
					id: "c-multiline",
					from_finding_id: f1.id,
					to_finding_id: f2.id,
					relationship: "contradicts",
					strength: 0.92,
					reasoning: "Contradiction line 1\n## Injected Contradiction Heading",
					created_by: "legal",
					round: 2,
					created_at: "2026-03-14T17:40:00Z",
				},
			],
			theses: [
				{
					...state.theses[0],
					evidence: [
						{
							finding_id: f1.id,
							reasoning: "Evidence line 1\n## Injected Evidence Heading",
							relevance: "primary",
						},
					],
					votes: [
						{
							agent_id: "legal",
							vote: "challenge",
							reasoning: "Vote line 1\n### Injected Vote Heading",
						},
					],
					risks: ["Risk line 1\n## Injected Thesis Risk Heading"],
				},
			],
		};

		const mutatedSummary: StructuredSummary = {
			...summary,
			headline: "Headline line 1\n## Injected Headline",
			riskMatrix: [
				{
					title: "Risk Title\n## Heading",
					severity: "high",
					source: "challenge_vote",
					description: "Risk Desc\n- injected bullet",
					relatedFindingIds: [f1.id],
				},
			],
			recommendations: [
				{
					action: "Action line 1\n## Injected Action",
					priority: "high",
					reasoning: "Reasoning line 1\n### Injected Reasoning",
				},
			],
			blindSpots: [
				{
					topic: "Topic",
					coveredBy: ["financial"],
					missedBy: ["legal"],
					impact: "Impact line 1\n## Injected Impact",
				},
			],
			sources: [{ title: "SEC 10-K Filing", url: "  https://example.com/filing  ", citedBy: ["legal"] }],
		};

		const md = buildExecutiveBriefMarkdown(mutatedState, mutatedSummary);
		expect(md).toContain("**Headline line 1 ## Injected Headline**");
		expect(md).toContain("Evidence line 1 ## Injected Evidence Heading");
		expect(md).toContain("Vote line 1 ### Injected Vote Heading");
		expect(md).toContain("- Risk line 1 ## Injected Thesis Risk Heading");
		expect(md).toContain("Contradiction line 1 ## Injected Contradiction Heading");
		expect(md).toContain("- **[HIGH] Risk Title ## Heading**: Risk Desc - injected bullet");
		expect(md).toContain("- **[HIGH] Action line 1 ## Injected Action** — Reasoning line 1 ### Injected Reasoning");
		expect(md).toContain("Impact line 1 ## Injected Impact");

		// No injected headings on their own lines
		expect(md).not.toMatch(/^## Injected/m);
		expect(md).not.toMatch(/^### Injected/m);

		// Trimmed URL from summary.sources deduplicates with finding.references into one Key Sources bullet
		const keySourcesSection = md.split("## Key Sources")[1] ?? "";
		const filingMatches = keySourcesSection.match(/https:\/\/example\.com\/filing/g) ?? [];
		expect(filingMatches).toHaveLength(1);
		expect(keySourcesSection).toContain("Legal");
		expect(keySourcesSection).toContain("Financial");
		expect(keySourcesSection).not.toContain("vbscript:");
		expect(keySourcesSection).not.toContain("https://example.com/\r\nbad");

		// Fallback null-summary risk and next steps also sanitize multi-line thesis risks
		const fallbackMd = buildExecutiveBriefMarkdown(mutatedState, null);
		expect(fallbackMd).toContain("- **T1**: Risk line 1 ## Injected Thesis Risk Heading");
		expect(fallbackMd).toContain("- Validate and mitigate: Risk line 1 ## Injected Thesis Risk Heading");
		expect(fallbackMd).not.toMatch(/^## Injected/m);
	});
});

describe("downloadTextFile", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("returns false when document or URL.createObjectURL is unavailable", () => {
		expect(downloadTextFile("brief.md", "# Brief")).toBe(false);

		const fakeBody = { appendChild: vi.fn(), removeChild: vi.fn() };
		vi.stubGlobal("document", { body: fakeBody, createElement: vi.fn() });
		vi.stubGlobal("URL", {});
		expect(downloadTextFile("brief.md", "# Brief", "text/markdown")).toBe(false);
	});

	it("triggers anchor download, cleans up the anchor, schedules object URL revocation, and returns true", () => {
		vi.useFakeTimers();

		const click = vi.fn();
		const removeChild = vi.fn();
		const fakeAnchor: {
			href: string;
			download: string;
			style: { display: string };
			parentNode: { removeChild: typeof removeChild } | null;
			click: typeof click;
		} = {
			href: "",
			download: "",
			style: { display: "" },
			parentNode: null,
			click,
		};
		const fakeBody = {
			appendChild: vi.fn((node: typeof fakeAnchor) => {
				node.parentNode = { removeChild };
				return node;
			}),
			removeChild,
		};
		const createElement = vi.fn(() => fakeAnchor);
		const createObjectURL = vi.fn(() => "blob:insight-swarm/brief-1");
		const revokeObjectURL = vi.fn();

		vi.stubGlobal("document", { body: fakeBody, createElement });
		vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

		const ok = downloadTextFile("executive-brief.md", "# Brief", "text/markdown;charset=utf-8");

		expect(ok).toBe(true);
		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect(createElement).toHaveBeenCalledWith("a");
		expect(fakeAnchor.href).toBe("blob:insight-swarm/brief-1");
		expect(fakeAnchor.download).toBe("executive-brief.md");
		expect(fakeAnchor.style.display).toBe("none");
		expect(fakeBody.appendChild).toHaveBeenCalledWith(fakeAnchor);
		expect(click).toHaveBeenCalledTimes(1);
		expect(removeChild).toHaveBeenCalledWith(fakeAnchor);
		expect(revokeObjectURL).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1000);
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:insight-swarm/brief-1");
	});

	it("sanitizes unsafe download filenames and returns false cleanly when Blob or createObjectURL throws", () => {
		vi.useFakeTimers();

		const click = vi.fn();
		const removeChild = vi.fn();
		const fakeAnchor = {
			href: "",
			download: "",
			style: { display: "" },
			parentNode: null as { removeChild: typeof removeChild } | null,
			click,
		};
		const fakeBody = {
			appendChild: vi.fn((node: typeof fakeAnchor) => {
				node.parentNode = { removeChild };
				return node;
			}),
			removeChild,
		};
		const createElement = vi.fn(() => fakeAnchor);
		const revokeObjectURL = vi.fn();

		// createObjectURL throws -> returns false without scheduling revokeObjectURL
		const throwingCreateObjectURL = vi.fn(() => {
			throw new Error("QuotaExceededError");
		});
		vi.stubGlobal("document", { body: fakeBody, createElement });
		vi.stubGlobal("URL", { createObjectURL: throwingCreateObjectURL, revokeObjectURL });
		expect(downloadTextFile("brief.md", "# Brief")).toBe(false);
		vi.advanceTimersByTime(2000);
		expect(revokeObjectURL).not.toHaveBeenCalled();

		// new Blob throws -> returns false without calling createObjectURL or revokeObjectURL
		const createObjectURL = vi.fn(() => "blob:insight-swarm/brief-2");
		vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
		vi.stubGlobal(
			"Blob",
			class ThrowingBlob {
				constructor() {
					throw new Error("Blob allocation failed");
				}
			},
		);
		expect(downloadTextFile("brief.md", "# Brief")).toBe(false);
		expect(createObjectURL).not.toHaveBeenCalled();
		vi.advanceTimersByTime(2000);
		expect(revokeObjectURL).not.toHaveBeenCalled();

		// Restore Blob and verify unsafe filename is sanitized on anchor.download
		vi.unstubAllGlobals();
		vi.stubGlobal("document", { body: fakeBody, createElement });
		vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
		expect(downloadTextFile("../../evil:name\r\n.md", "# Brief")).toBe(true);
		expect(fakeAnchor.download).toBe("evilname.md");
		vi.advanceTimersByTime(1000);
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:insight-swarm/brief-2");
	});
});
