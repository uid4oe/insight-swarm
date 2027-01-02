import { type AgentMap, buildAgentMap, getAgentLabel, getAgentShortLabel } from "./agents";
import { buildFindingIndexMap, computeEmergenceAnalytics, resolveFindingUuidMentions } from "./emergence-analytics";
import { getDisplayThesisStatus, pctLabel, truncateExcerpt } from "./format";
import { isRecord, normalizeStructuredSummary, normalizeTaskState } from "./normalize";
import type { Connection, Finding, InvestmentThesis, ReactionDialogue, StructuredSummary, TaskState } from "./types";

const STOPWORDS = new Set([
	"a",
	"about",
	"all",
	"am",
	"an",
	"and",
	"any",
	"are",
	"as",
	"at",
	"be",
	"because",
	"been",
	"between",
	"both",
	"but",
	"by",
	"can",
	"could",
	"did",
	"do",
	"does",
	"for",
	"from",
	"had",
	"has",
	"have",
	"here",
	"how",
	"i",
	"if",
	"in",
	"into",
	"is",
	"it",
	"its",
	"just",
	"me",
	"more",
	"most",
	"my",
	"no",
	"not",
	"of",
	"on",
	"or",
	"our",
	"out",
	"over",
	"say",
	"should",
	"show",
	"so",
	"some",
	"tell",
	"than",
	"that",
	"the",
	"their",
	"them",
	"there",
	"these",
	"they",
	"this",
	"those",
	"to",
	"up",
	"us",
	"very",
	"was",
	"we",
	"were",
	"what",
	"when",
	"where",
	"which",
	"who",
	"why",
	"will",
	"with",
	"would",
	"you",
	"your",
]);

const GENERIC_AGENT_INQUIRY_TOKENS = new Set([
	"agent",
	"analysi",
	"analyst",
	"across",
	"argue",
	"argued",
	"conclude",
	"concluded",
	"conclusion",
	"confidence",
	"confident",
	"contribution",
	"cover",
	"covered",
	"detail",
	"discover",
	"discovered",
	"everyth",
	"explain",
	"find",
	"finding",
	"focus",
	"found",
	"highest",
	"highlight",
	"insight",
	"key",
	"main",
	"overview",
	"perspective",
	"point",
	"position",
	"recommend",
	"recommendation",
	"report",
	"reported",
	"role",
	"round",
	"said",
	"specialist",
	"stance",
	"strongest",
	"summar",
	"summarize",
	"summary",
	"takeaway",
	"think",
	"top",
	"uncover",
	"uncovered",
	"view",
	"vote",
	"voted",
	"work",
]);

const W_TITLE = 3.0;
const W_TAGS = 1.8;
const W_BODY = 1.0;
const BM25_K1 = 1.5;
const BM25_B = 0.75;
const MIN_PREFIX_LEN = 4;

function stem(token: string): string {
	if (token.length > 5 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
	if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3);
	if (token.length > 4 && token.endsWith("ed")) return token.slice(0, -2);
	if (token.length > 4 && token.endsWith("es")) return token.slice(0, -2);
	if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
	return token;
}

function normalizeCompounds(lower: string): string {
	return lower
		.replace(/\bm\s*&\s*a\b/g, "ma merger acquisition")
		.replace(/\br\s*&\s*d\b/g, "rd research development")
		.replace(/\bp\s*&\s*l\b/g, "pl")
		.replace(/(?<![a-z0-9/])p\s*\/\s*e(?![a-z0-9/])/g, "pe")
		.replace(/(?<![a-z0-9/])y\s*\/\s*y(?![a-z0-9/])/g, "yy")
		.replace(/(?<![a-z0-9/])q\s*\/\s*q(?![a-z0-9/])/g, "qq")
		.replace(/\by-o-y\b/g, "yoy")
		.replace(/\bq-o-q\b/g, "qoq")
		.replace(/\bs-1\b/g, "s1")
		.replace(/\bf-1\b/g, "f1")
		.replace(/\b10-([kq])\b/g, "10$1")
		.replace(/\b8-k\b/g, "8k")
		.replace(/\bq-([1-4])\b/g, "q$1")
		.replace(/\bb-2-([bc])\b/g, "b2$1");
}

function tokenize(text: string): string[] {
	return normalizeCompounds(text.toLowerCase())
		.replace(/[^a-z0-9\s]/g, " ")
		.split(/\s+/)
		.filter((w) => w.length > 1 && !STOPWORDS.has(w))
		.map(stem);
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeMarkdownInline(value: string): string {
	return value
		.replace(/[\r\n]+/g, " ")
		.replace(/([\\`*_[\](){}#+\-!|~<>])/g, "\\$1")
		.replace(/:\/\//g, "\\://");
}

const SEVERITY_RANK: Record<"high" | "medium" | "low", number> = { high: 0, medium: 1, low: 2 };

function formatFindingTitle(finding: Finding, findingIndexMap: Map<string, number>): string {
	const idx = findingIndexMap.get(finding.id);
	return idx !== undefined ? `#${idx} ${finding.title}` : finding.title;
}

const GENERIC_DISAGREEMENT_TOKENS = new Set(
	tokenize(
		"agent agents all across analysis argue argued arguing argument arguments between biggest challenge challenged challenges clash clashed clashes conflict conflicted conflicts contradict contradicted contradicts contradiction contradictions debate debated debates disagree disagreed disagrees disagreement disagreements dissent each key main major most opposition other point points round rounds specialist specialists split swarm tension tensions top",
	),
);

const GENERIC_RISK_TOKENS = new Set(
	tokenize(
		"agent agents all analysis biggest blind spot spots blindspot blindspots concern concerns critical downside downsides flag flags high highest identify key list main major overall primary red risk risks severe severity summarize summary swarm tension tensions threat threats top vulnerability vulnerabilities vulnerable weakness weaknesses",
	),
);

const GENERIC_OVERVIEW_TOKENS = new Set(
	tokenize(
		"analysis brief dr executive give headline key main overall overview quick summarize summary takeaway tl tldr",
	),
);

const GENERIC_THESIS_REF_TOKENS = new Set(
	tokenize(
		"about analysis analyze check compare comparison confidence contrast describe detail details difference differences evidence explain explanation give info information key list main overview position positions read review risk risks show stance status summarize summary support thesis theses view vote votes vs versus",
	),
);

const GENERIC_RECOMMENDATION_TOKENS = new Set(
	tokenize(
		"acquire action actions advice advise agent agents all analysis buy commit conclusion conclusions deal decision decisions diligence do final give investment invest item items key main next overall plan priority prioritize prioritized proceed recommend recommendation recommendations recommended step steps suggest suggested suggestion suggestions summary swarm take top verdict verdicts",
	),
);

const GENERIC_CONVERGENCE_TOKENS = new Set(
	tokenize(
		"across agent agents all analysis build built by connection connections converge converged convergence converging debate evolve evolved evolution finding findings graph happen happened link links mature maturity over progress progression round rounds specialist specialists swarm synthesis synthesize synthesized thesis theses",
	),
);

const GENERIC_TOP_FINDINGS_TOKENS = new Set(
	tokenize(
		"agent agents all analysis best confidence confident discovery discoveries finding findings give graph highest insight insights key list main most overview primary ranked show strongest summary swarm top",
	),
);

function voteSummary(thesis: InvestmentThesis): string {
	const support = thesis.votes.filter((v) => v.vote === "support").length;
	const challenge = thesis.votes.filter((v) => v.vote === "challenge").length;
	return `${support} support / ${challenge} challenge`;
}

function selectStrongestThesisIndex(theses: InvestmentThesis[], findingMap: Map<string, Finding>): number {
	let bestIdx = 0;
	const score = (t: InvestmentThesis) => {
		const distinctAgents = new Set(
			t.evidence.map((e) => findingMap.get(e.finding_id)?.agent_id).filter((a): a is string => Boolean(a)),
		).size;
		return {
			confidence: t.confidence,
			distinctAgents,
			votes: t.votes.length,
			evidence: t.evidence.length,
		};
	};

	let best = score(theses[0]);
	for (let i = 1; i < theses.length; i++) {
		const cur = score(theses[i]);
		if (
			cur.confidence > best.confidence ||
			(cur.confidence === best.confidence && cur.distinctAgents > best.distinctAgents) ||
			(cur.confidence === best.confidence && cur.distinctAgents === best.distinctAgents && cur.votes > best.votes) ||
			(cur.confidence === best.confidence &&
				cur.distinctAgents === best.distinctAgents &&
				cur.votes === best.votes &&
				cur.evidence > best.evidence)
		) {
			bestIdx = i;
			best = cur;
		}
	}
	return bestIdx;
}

function formatThesisDetailAnswer(
	thesis: InvestmentThesis,
	index: number,
	findingMap: Map<string, Finding>,
	agentMap: AgentMap,
	findingIndexMap: Map<string, number>,
): string {
	const evidenceFindings = thesis.evidence
		.map((e) => ({ item: e, finding: findingMap.get(e.finding_id) }))
		.filter((x): x is { item: InvestmentThesis["evidence"][number]; finding: Finding } => Boolean(x.finding));
	const distinctAgents = new Set(evidenceFindings.map((e) => e.finding.agent_id)).size;

	const lines: string[] = [
		`### T${index + 1}: ${thesis.title}`,
		`**Confidence:** ${pctLabel(thesis.confidence)} · **Status:** ${getDisplayThesisStatus(thesis)} · **Votes:** ${voteSummary(thesis)} · **Convergence:** ${distinctAgents} agents`,
		thesis.thesis,
	];

	if (evidenceFindings.length > 0) {
		lines.push("### Supporting Evidence");
		for (const { item, finding } of evidenceFindings.slice(0, 6)) {
			const label = getAgentShortLabel(finding.agent_id, agentMap);
			lines.push(
				`- **${formatFindingTitle(finding, findingIndexMap)}** (${label} · R${finding.round} · ${pctLabel(finding.confidence)} · ${item.relevance}): ${item.reasoning || truncateExcerpt(finding.description, 160)}`,
			);
		}
	}

	if (thesis.votes.length > 0) {
		lines.push("### Agent Votes");
		for (const v of thesis.votes) {
			const label = getAgentShortLabel(v.agent_id, agentMap);
			lines.push(`- **${label}** (${v.vote}): ${v.reasoning}`);
		}
	}

	if (thesis.risks.length > 0) {
		lines.push("### Key Risks");
		for (const r of thesis.risks.slice(0, 4)) {
			lines.push(`- ${r}`);
		}
	}

	return lines.join("\n");
}

function formatThesisComparisonAnswer(
	entries: Array<{ thesis: InvestmentThesis; index: number; num: number }>,
	missingNums: number[],
	state: TaskState,
	findingMap: Map<string, Finding>,
	agentMap: AgentMap,
	findingIndexMap: Map<string, number>,
): string {
	const heading = `### Comparing ${entries.map((e) => `T${e.num}`).join(" vs ")}`;
	const lines: string[] = [heading];

	if (missingNums.length > 0) {
		lines.push(
			`Note: ${missingNums.map((n) => `**T${n}**`).join(", ")} not found (this analysis has **${state.theses.length}** ${state.theses.length === 1 ? "thesis" : "theses"}).`,
		);
	}

	const evidenceSets = new Map<number, Set<string>>();
	for (const { thesis, num } of entries) {
		const evIds = new Set<string>();
		const agents = new Set<string>();
		for (const e of thesis.evidence) {
			const f = findingMap.get(e.finding_id);
			if (f) {
				evIds.add(f.id);
				agents.add(f.agent_id);
			}
		}
		evidenceSets.set(num, evIds);
		lines.push(
			`- **T${num}: ${thesis.title}** — **Confidence:** ${pctLabel(thesis.confidence)} · **Status:** ${getDisplayThesisStatus(thesis)} · **Author:** ${getAgentShortLabel(thesis.created_by, agentMap)} · **Convergence:** ${agents.size} agents · **Votes:** ${voteSummary(thesis)}`,
		);
	}

	lines.push("### Core Positions");
	for (const { thesis, num } of entries) {
		lines.push(`- **T${num}:** ${thesis.thesis}`);
	}

	lines.push("### Votes & Challenges");
	for (const { thesis, num } of entries) {
		const supporters = thesis.votes
			.filter((v) => v.vote === "support")
			.map((v) => getAgentShortLabel(v.agent_id, agentMap));
		const challengers = thesis.votes
			.filter((v) => v.vote === "challenge")
			.map((v) => getAgentShortLabel(v.agent_id, agentMap));
		const topChallenge = thesis.votes.find((v) => v.vote === "challenge");
		const challengeSnippet = topChallenge
			? ` — Key challenge (${getAgentShortLabel(topChallenge.agent_id, agentMap)}): ${truncateExcerpt(topChallenge.reasoning, 180)}`
			: "";
		lines.push(
			`- **T${num}:** Support (${supporters.join(", ") || "none"}) · Challenge (${challengers.join(", ") || "none"})${challengeSnippet}`,
		);
	}

	const findingToTheses = new Map<string, number[]>();
	for (const { num } of entries) {
		const evSet = evidenceSets.get(num) ?? new Set<string>();
		for (const fid of evSet) {
			const arr = findingToTheses.get(fid) ?? [];
			arr.push(num);
			findingToTheses.set(fid, arr);
		}
	}

	const sharedFindings = [...findingToTheses.entries()]
		.filter(([, nums]) => nums.length >= 2)
		.map(([fid, nums]) => ({ finding: findingMap.get(fid), nums }))
		.filter((x): x is { finding: Finding; nums: number[] } => Boolean(x.finding));

	lines.push("### Shared vs Diverging Evidence");
	if (sharedFindings.length > 0) {
		for (const { finding, nums } of sharedFindings.slice(0, 4)) {
			const citedBy = nums.map((n) => `T${n}`).join(" & ");
			lines.push(
				`- **Shared (${citedBy}):** **${formatFindingTitle(finding, findingIndexMap)}** (${getAgentShortLabel(finding.agent_id, agentMap)} · R${finding.round} · ${pctLabel(finding.confidence)})`,
			);
		}
	} else {
		lines.push("- **Shared evidence:** None — these theses draw from distinct evidence sets.");
	}

	for (const { thesis, num } of entries) {
		const uniqueItems = thesis.evidence
			.map((e) => ({ item: e, finding: findingMap.get(e.finding_id) }))
			.filter(
				(x): x is { item: InvestmentThesis["evidence"][number]; finding: Finding } =>
					x.finding !== undefined && (findingToTheses.get(x.finding.id)?.length ?? 0) === 1,
			);
		if (uniqueItems.length > 0) {
			const summaryItems = uniqueItems
				.slice(0, 3)
				.map(
					({ finding }) =>
						`**${formatFindingTitle(finding, findingIndexMap)}** (${getAgentShortLabel(finding.agent_id, agentMap)})`,
				)
				.join("; ");
			lines.push(`- **Unique to T${num}:** ${summaryItems}`);
		}
	}

	const crossLinks = state.connections
		.filter((c) => {
			const fromTheses = findingToTheses.get(c.from_finding_id);
			const toTheses = findingToTheses.get(c.to_finding_id);
			if (!fromTheses || !toTheses) return false;
			return fromTheses.some((a) => toTheses.some((b) => a !== b));
		})
		.sort((a, b) => {
			const aContra = a.relationship === "contradicts" ? 1 : 0;
			const bContra = b.relationship === "contradicts" ? 1 : 0;
			return bContra - aContra || b.strength - a.strength;
		});

	if (crossLinks.length > 0) {
		lines.push("### Cross-Thesis Graph Links");
		for (const c of crossLinks.slice(0, 3)) {
			const from = findingMap.get(c.from_finding_id);
			const to = findingMap.get(c.to_finding_id);
			lines.push(
				`- **${c.relationship.toUpperCase()}** (${pctLabel(c.strength)}): "${from ? formatFindingTitle(from, findingIndexMap) : c.from_finding_id}" → "${to ? formatFindingTitle(to, findingIndexMap) : c.to_finding_id}" — ${truncateExcerpt(c.reasoning, 160)}`,
			);
		}
	}

	const hasAnyRisks = entries.some((e) => e.thesis.risks.length > 0);
	if (hasAnyRisks) {
		lines.push("### Distinct Risks");
		for (const { thesis, num } of entries) {
			if (thesis.risks.length > 0) {
				lines.push(`- **T${num}:** ${thesis.risks.slice(0, 3).join("; ")}`);
			}
		}
	}

	return lines.join("\n");
}

function answerDisagreements(
	state: TaskState,
	summary: StructuredSummary | null,
	findingMap: Map<string, Finding>,
	agentMap: AgentMap,
	findingIndexMap: Map<string, number>,
): string {
	const lines: string[] = ["### Key Disagreements & Contradictions"];

	if (summary?.disagreementScore) {
		const ds = summary.disagreementScore;
		lines.push(
			`Overall debate metrics: **${pctLabel(ds.challengeVoteRatio)}** challenge vote ratio, **${ds.tensionCount}** recorded tensions (**${ds.unresolvedTensions}** unresolved).`,
		);
	}

	if (summary?.keyDebates && summary.keyDebates.length > 0) {
		lines.push("### Key Agent Debates");
		for (const d of summary.keyDebates) {
			const names = d.agents.map((a) => getAgentShortLabel(a, agentMap)).join(", ");
			lines.push(`- **${d.topic}** (${d.resolution.replace("_", " ")} · ${names}): ${d.summary}`);
		}
	}

	const challengeVotes = state.theses.flatMap((t, idx) =>
		t.votes
			.filter((v) => v.vote === "challenge")
			.map((v) => ({ thesisLabel: `T${idx + 1}`, thesisTitle: t.title, vote: v })),
	);
	if (challengeVotes.length > 0) {
		lines.push("### Thesis Challenge Votes");
		for (const cv of challengeVotes.slice(0, 5)) {
			const label = getAgentShortLabel(cv.vote.agent_id, agentMap);
			lines.push(`- **${label}** challenged **${cv.thesisLabel}** (${cv.thesisTitle}): ${cv.vote.reasoning}`);
		}
	}

	if (summary?.tensionMap && summary.tensionMap.length > 0) {
		lines.push("### Cross-Agent Tensions");
		for (const t of summary.tensionMap.slice(0, 4)) {
			const a = getAgentShortLabel(t.findingA.agent, agentMap);
			const b = getAgentShortLabel(t.findingB.agent, agentMap);
			const fA = findingMap.get(t.findingA.id);
			const fB = findingMap.get(t.findingB.id);
			const titleA = fA ? formatFindingTitle(fA, findingIndexMap) : t.findingA.title;
			const titleB = fB ? formatFindingTitle(fB, findingIndexMap) : t.findingB.title;
			lines.push(`- **${a}** ("${titleA}") vs **${b}** ("${titleB}"): ${t.reasoning}`);
		}
	} else {
		const contradictions = state.connections.filter((c) => c.relationship === "contradicts");
		if (contradictions.length > 0) {
			lines.push("### Contradictory Connections");
			for (const c of contradictions.slice(0, 4)) {
				const from = findingMap.get(c.from_finding_id);
				const to = findingMap.get(c.to_finding_id);
				const creator = getAgentShortLabel(c.created_by, agentMap);
				lines.push(
					`- **${creator}** (R${c.round}, ${pctLabel(c.strength)}): "${from ? formatFindingTitle(from, findingIndexMap) : c.from_finding_id}" contradicts "${to ? formatFindingTitle(to, findingIndexMap) : c.to_finding_id}" — ${c.reasoning}`,
				);
			}
		}
	}

	if (lines.length === 1) {
		lines.push("Agents largely converged without major unresolved contradictions in this analysis.");
	}
	return lines.join("\n");
}

function answerRisks(
	state: TaskState,
	summary: StructuredSummary | null,
	findingMap: Map<string, Finding>,
	agentMap: AgentMap,
	findingIndexMap: Map<string, number>,
): string {
	const lines: string[] = ["### Highest-Severity Risks & Tensions"];

	if (summary?.riskMatrix && summary.riskMatrix.length > 0) {
		const sorted = [...summary.riskMatrix].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
		for (const r of sorted.slice(0, 6)) {
			lines.push(`- **[${r.severity.toUpperCase()}] ${r.title}**: ${r.description}`);
		}
	} else {
		const thesisRisks = state.theses.flatMap((t, idx) => t.risks.map((r) => ({ label: `T${idx + 1}`, risk: r })));
		for (const item of thesisRisks.slice(0, 6)) {
			lines.push(`- **${item.label}**: ${item.risk}`);
		}
	}

	if (summary?.blindSpots && summary.blindSpots.length > 0) {
		lines.push("### Analytical Blind Spots");
		for (const bs of summary.blindSpots.slice(0, 3)) {
			const missed = bs.missedBy.map((a) => getAgentShortLabel(a, agentMap)).join(", ");
			lines.push(`- **${bs.topic}** (missed by ${missed}): ${bs.impact}`);
		}
	}

	if (summary?.tensionMap && summary.tensionMap.length > 0) {
		lines.push("### Top Unresolved Tensions");
		for (const t of summary.tensionMap.slice(0, 3)) {
			const a = getAgentShortLabel(t.findingA.agent, agentMap);
			const b = getAgentShortLabel(t.findingB.agent, agentMap);
			lines.push(`- **${a}** vs **${b}** (${t.relationship}): ${t.reasoning}`);
		}
	} else {
		const contradictions = state.connections
			.filter((c) => c.relationship === "contradicts")
			.sort((a, b) => b.strength - a.strength || b.round - a.round);
		if (contradictions.length > 0) {
			lines.push("### Top Unresolved Tensions");
			for (const c of contradictions.slice(0, 3)) {
				const from = findingMap.get(c.from_finding_id);
				const to = findingMap.get(c.to_finding_id);
				const agentA = getAgentShortLabel(from?.agent_id ?? c.created_by, agentMap);
				const agentB = getAgentShortLabel(to?.agent_id ?? c.created_by, agentMap);
				const titleA = from ? formatFindingTitle(from, findingIndexMap) : c.from_finding_id;
				const titleB = to ? formatFindingTitle(to, findingIndexMap) : c.to_finding_id;
				lines.push(
					`- **${agentA}** ("${titleA}") vs **${agentB}** ("${titleB}") (contradicts · ${pctLabel(c.strength)}): ${c.reasoning}`,
				);
			}
		}
	}

	if (lines.length === 1) {
		lines.push("No high-severity risks, contradictions, or blind spots were recorded in this analysis.");
	}

	return lines.join("\n");
}

function answerConvergence(
	state: TaskState,
	summary: StructuredSummary | null,
	agentMap: ReturnType<typeof buildAgentMap>,
): string {
	const lines: string[] = ["### Round-by-Round Convergence"];
	if (state.findings.length === 0 && state.connections.length === 0 && state.theses.length === 0) {
		lines.push("No findings, graph links, or theses have been recorded across rounds yet.");
		return lines.join("\n");
	}

	const analytics = computeEmergenceAnalytics(state, summary);
	const activeAgents = new Set(state.findings.map((f) => f.agent_id)).size;
	const roundCount = analytics.roundMaturity.length;
	lines.push(
		`Across **${roundCount}** ${roundCount === 1 ? "round" : "rounds"}, **${activeAgents}** ${activeAgents === 1 ? "agent" : "agents"} produced **${state.findings.length}** findings, **${analytics.totalConnections}** links (**${pctLabel(analytics.crossAgentConnectionRate)}** cross-agent), and **${state.theses.length}** synthesized ${state.theses.length === 1 ? "thesis" : "theses"}.`,
	);

	for (const point of analytics.roundMaturity) {
		const roundAgents = [
			...new Set(
				state.findings.filter((f) => f.round === point.round).map((f) => getAgentShortLabel(f.agent_id, agentMap)),
			),
		];
		const parts: string[] = [
			`${point.findings} ${point.findings === 1 ? "finding" : "findings"}`,
			`${point.connections} ${point.connections === 1 ? "link" : "links"}${point.crossAgentConnections > 0 ? ` (${point.crossAgentConnections} cross-agent)` : ""}`,
		];
		if (point.contradictions > 0) {
			parts.push(`${point.contradictions} ${point.contradictions === 1 ? "contradiction" : "contradictions"}`);
		}
		if (point.theses > 0) {
			parts.push(`${point.theses} ${point.theses === 1 ? "thesis" : "theses"}`);
		}
		const agentSuffix = roundAgents.length > 0 ? ` — active: ${roundAgents.join(", ")}` : "";
		lines.push(`- **R${point.round}:** ${parts.join(" · ")}${agentSuffix}`);
	}

	if (state.theses.length > 0) {
		lines.push("### Synthesized Theses");
		for (let i = 0; i < state.theses.length; i++) {
			const t = state.theses[i];
			lines.push(
				`- **T${i + 1}: ${t.title}** (${pctLabel(t.confidence)} · ${getDisplayThesisStatus(t)} · ${voteSummary(t)})`,
			);
		}
	}

	return lines.join("\n");
}

function answerTopFindings(
	state: TaskState,
	agentMap: ReturnType<typeof buildAgentMap>,
	findingIndexMap: Map<string, number>,
): string {
	const lines: string[] = ["### Highest-Confidence Findings"];
	if (state.findings.length === 0) {
		lines.push("No findings have been recorded in this analysis yet.");
		return lines.join("\n");
	}

	const sorted = [...state.findings].sort(
		(a, b) =>
			b.confidence - a.confidence ||
			a.round - b.round ||
			(findingIndexMap.get(a.id) ?? 0) - (findingIndexMap.get(b.id) ?? 0),
	);
	const top = sorted.slice(0, 6);
	const avgConf = state.findings.reduce((sum, f) => sum + f.confidence, 0) / state.findings.length;
	lines.push(
		`Top **${top.length}** of **${state.findings.length}** findings ranked by confidence (graph average **${pctLabel(avgConf)}**):`,
	);

	for (const f of top) {
		const label = getAgentShortLabel(f.agent_id, agentMap);
		lines.push(
			`- **${formatFindingTitle(f, findingIndexMap)}** (${label} · R${f.round} · ${pctLabel(f.confidence)}): ${truncateExcerpt(f.description, 180)}`,
		);
	}

	return lines.join("\n");
}

function answerRecommendations(
	state: TaskState,
	summary: StructuredSummary | null,
	findingMap: Map<string, Finding>,
): string {
	const lines: string[] = ["### Recommended Next Steps"];
	if (summary?.headline) {
		lines.push(`**Executive headline:** ${summary.headline}`);
	}

	if (summary?.recommendations && summary.recommendations.length > 0) {
		const sorted = [...summary.recommendations].sort((a, b) => SEVERITY_RANK[a.priority] - SEVERITY_RANK[b.priority]);
		for (const r of sorted) {
			lines.push(`- **[${r.priority.toUpperCase()}] ${r.action}**${r.reasoning ? ` — ${r.reasoning}` : ""}`);
		}
	} else if (state.theses.length > 0) {
		const bestIdx = selectStrongestThesisIndex(state.theses, findingMap);
		const best = state.theses[bestIdx];
		lines.push(`Primary thesis **${best.title}** stands at **${pctLabel(best.confidence)}** confidence.`);
		for (const risk of best.risks.slice(0, 3)) {
			lines.push(`- Validate and mitigate: ${risk}`);
		}
	} else if (state.findings.length > 0) {
		lines.push("Review the highest-confidence findings and unresolved contradictions before committing capital.");
	} else {
		lines.push("No recommendations or findings have been recorded in this analysis yet.");
	}

	return lines.join("\n");
}

function answerAgentFocus(
	agentId: string,
	state: TaskState,
	summary: StructuredSummary | null,
	agentMap: ReturnType<typeof buildAgentMap>,
	findingIndexMap: Map<string, number>,
): string {
	const label = getAgentShortLabel(agentId, agentMap);
	const findings = state.findings.filter((f) => f.agent_id === agentId).sort((a, b) => b.confidence - a.confidence);
	const conns = state.connections.filter((c) => c.created_by === agentId);
	const breakdown = summary?.agentBreakdown?.find((b) => b.agentId === agentId);

	const avgConf =
		breakdown?.avgConfidence ??
		(findings.length > 0 ? findings.reduce((acc, f) => acc + f.confidence, 0) / findings.length : 0);

	const lines: string[] = [
		`### ${label} Agent Analysis`,
		`Produced **${findings.length}** findings (avg confidence **${pctLabel(avgConf)}**) and **${conns.length}** graph connections.`,
	];

	if (findings.length > 0) {
		lines.push("### Top Findings");
		for (const f of findings.slice(0, 5)) {
			lines.push(
				`- **${formatFindingTitle(f, findingIndexMap)}** (R${f.round} · ${pctLabel(f.confidence)} · ${f.category}): ${truncateExcerpt(f.description, 180)}`,
			);
		}
	}

	const votes = state.theses.flatMap((t, idx) =>
		t.votes.filter((v) => v.agent_id === agentId).map((v) => ({ label: `T${idx + 1}`, title: t.title, vote: v })),
	);
	if (votes.length > 0) {
		lines.push("### Thesis Positions");
		for (const item of votes) {
			lines.push(`- **${item.vote.vote.toUpperCase()}** on **${item.label}** (${item.title}): ${item.vote.reasoning}`);
		}
	}

	return lines.join("\n");
}

function answerAgentComparison(
	agentA: string,
	agentB: string,
	state: TaskState,
	summary: StructuredSummary | null,
	findingMap: Map<string, Finding>,
	agentMap: AgentMap,
	findingIndexMap: Map<string, number>,
): string {
	const labelA = getAgentShortLabel(agentA, agentMap);
	const labelB = getAgentShortLabel(agentB, agentMap);

	const findingsA = state.findings.filter((f) => f.agent_id === agentA).sort((a, b) => b.confidence - a.confidence);
	const findingsB = state.findings.filter((f) => f.agent_id === agentB).sort((a, b) => b.confidence - a.confidence);
	const avgA = findingsA.length > 0 ? findingsA.reduce((s, f) => s + f.confidence, 0) / findingsA.length : 0;
	const avgB = findingsB.length > 0 ? findingsB.reduce((s, f) => s + f.confidence, 0) / findingsB.length : 0;

	const lines: string[] = [
		`### ${labelA} vs ${labelB} Comparison`,
		`- **${labelA}:** ${findingsA.length} findings (avg confidence **${pctLabel(avgA)}**)`,
		`- **${labelB}:** ${findingsB.length} findings (avg confidence **${pctLabel(avgB)}**)`,
	];

	const directLinks = state.connections
		.filter((c) => {
			const fromAgent = findingMap.get(c.from_finding_id)?.agent_id;
			const toAgent = findingMap.get(c.to_finding_id)?.agent_id;
			return (fromAgent === agentA && toAgent === agentB) || (fromAgent === agentB && toAgent === agentA);
		})
		.sort((a, b) => {
			const aContra = a.relationship === "contradicts" ? 1 : 0;
			const bContra = b.relationship === "contradicts" ? 1 : 0;
			return bContra - aContra || b.strength - a.strength;
		});

	if (directLinks.length > 0) {
		lines.push("### Direct Cross-Agent Connections");
		for (const c of directLinks.slice(0, 5)) {
			const from = findingMap.get(c.from_finding_id);
			const to = findingMap.get(c.to_finding_id);
			lines.push(
				`- **${c.relationship.toUpperCase()}** (${pctLabel(c.strength)} · R${c.round}): "${from ? formatFindingTitle(from, findingIndexMap) : c.from_finding_id}" → "${to ? formatFindingTitle(to, findingIndexMap) : c.to_finding_id}" — ${c.reasoning}`,
			);
		}
	}

	const sharedTheses = state.theses
		.map((t, idx) => {
			const voteA = t.votes.find((v) => v.agent_id === agentA);
			const voteB = t.votes.find((v) => v.agent_id === agentB);
			const roleA = voteA ? voteA.vote : t.created_by === agentA ? "author" : null;
			const roleB = voteB ? voteB.vote : t.created_by === agentB ? "author" : null;
			return roleA || roleB ? { label: `T${idx + 1}`, title: t.title, roleA, roleB, voteA, voteB } : null;
		})
		.filter((item): item is NonNullable<typeof item> => item !== null);

	if (sharedTheses.length > 0) {
		lines.push("### Thesis Positions");
		for (const item of sharedTheses) {
			lines.push(
				`- **${item.label}: ${item.title}** — **${labelA}**: ${item.roleA ?? "no vote"} · **${labelB}**: ${item.roleB ?? "no vote"}`,
			);
		}
	}

	const sharedDebates = (summary?.keyDebates ?? []).filter(
		(d) => d.agents.includes(agentA) && d.agents.includes(agentB),
	);
	if (sharedDebates.length > 0) {
		lines.push("### Key Debates Involving Both");
		for (const d of sharedDebates) {
			lines.push(`- **${d.topic}** (${d.resolution.replace("_", " ")}): ${d.summary}`);
		}
	}

	if (findingsA.length > 0 || findingsB.length > 0) {
		lines.push("### Top Contrasting Findings");
		for (const f of findingsA.slice(0, 2)) {
			lines.push(
				`- **${labelA}** — **${formatFindingTitle(f, findingIndexMap)}** (R${f.round} · ${pctLabel(f.confidence)}): ${truncateExcerpt(f.description, 150)}`,
			);
		}
		for (const f of findingsB.slice(0, 2)) {
			lines.push(
				`- **${labelB}** — **${formatFindingTitle(f, findingIndexMap)}** (R${f.round} · ${pctLabel(f.confidence)}): ${truncateExcerpt(f.description, 150)}`,
			);
		}
	}

	return lines.join("\n");
}

function answerOverview(state: TaskState, summary: StructuredSummary | null): string {
	const lines: string[] = [];
	if (summary) {
		lines.push(`### ${summary.headline}`);
		lines.push(summary.overview);
		lines.push(
			`**Graph scale:** ${summary.stats.findings} findings · ${summary.stats.connections} connections · ${summary.stats.theses} theses · ${summary.stats.agentsActive} agents across ${summary.stats.roundsCompleted} rounds.`,
		);
	} else {
		lines.push(`### ${state.title || state.prompt || "Analysis Overview"}`);
		lines.push(
			`Analysis contains **${state.findings.length}** findings, **${state.connections.length}** connections, and **${state.theses.length}** theses.`,
		);
	}

	if (state.theses.length > 0) {
		lines.push("### Synthesized Theses");
		for (let i = 0; i < state.theses.length; i++) {
			const t = state.theses[i];
			lines.push(`- **T${i + 1}: ${t.title}** (${pctLabel(t.confidence)} · ${voteSummary(t)})`);
		}
	}
	return lines.join("\n");
}

interface SearchDoc {
	kind: "finding" | "thesis" | "connection" | "risk" | "debate" | "blindSpot" | "reaction";
	score: number;
	agentIds: string[];
	finding?: Finding;
	thesis?: InvestmentThesis;
	thesisIndex?: number;
	connection?: Connection;
	riskTitle?: string;
	riskSeverity?: string;
	riskDesc?: string;
	debateTopic?: string;
	debateAgents?: string[];
	debateResolution?: string;
	debateSummary?: string;
	blindSpotTopic?: string;
	blindSpotMissed?: string[];
	blindSpotImpact?: string;
	reactionDialogue?: ReactionDialogue;
}

interface IndexedField {
	length: number;
	tf: Map<string, number>;
}

interface FieldIndex {
	title: IndexedField;
	tags: IndexedField;
	body: IndexedField;
}

interface FieldAverages {
	title: number;
	tags: number;
	body: number;
}

interface AgentMatcher {
	id: string;
	patterns: RegExp[];
}

interface Bm25Index {
	rawDocs: Array<{ meta: Omit<SearchDoc, "score">; fields: FieldIndex }>;
	dfMap: Map<string, number>;
	avgLens: FieldAverages;
}

interface CachedCorpus {
	state: TaskState;
	summary: StructuredSummary | null;
	agentMap: AgentMap;
	findingMap: Map<string, Finding>;
	findingIndexMap: Map<string, number>;
	subjectTokens: Set<string>;
	agentMatchers: AgentMatcher[];
	bm25?: Bm25Index;
}

const NO_SUMMARY = {};
const corpusCache = new WeakMap<TaskState, WeakMap<object, CachedCorpus>>();

function buildIndexedField(tokens: string[]): IndexedField {
	const tf = new Map<string, number>();
	for (const tok of tokens) {
		tf.set(tok, (tf.get(tok) ?? 0) + 1);
	}
	return { length: tokens.length, tf };
}

function fieldTermFrequency(queryTerm: string, field: IndexedField): number {
	const exact = field.tf.get(queryTerm);
	if (exact !== undefined) return exact;
	let freq = 0;
	if (queryTerm.length >= MIN_PREFIX_LEN) {
		for (const [dt, count] of field.tf) {
			if (dt.length >= MIN_PREFIX_LEN && (dt.startsWith(queryTerm) || queryTerm.startsWith(dt))) {
				freq += 0.6 * count;
			}
		}
	}
	return freq;
}

function bm25fScore(
	queryTokens: string[],
	fields: FieldIndex,
	avgLens: FieldAverages,
	dfMap: Map<string, number>,
	totalDocs: number,
): number {
	if (queryTokens.length === 0) return 0;
	if (fields.title.length === 0 && fields.tags.length === 0 && fields.body.length === 0) return 0;

	let score = 0;
	for (const qt of new Set(queryTokens)) {
		let pseudoTf = 0;

		if (fields.title.length > 0) {
			const tf = fieldTermFrequency(qt, fields.title);
			if (tf > 0) {
				const norm = 1 - BM25_B + BM25_B * (fields.title.length / Math.max(avgLens.title, 1));
				pseudoTf += W_TITLE * (tf / norm);
			}
		}

		if (fields.tags.length > 0) {
			const tf = fieldTermFrequency(qt, fields.tags);
			if (tf > 0) {
				const norm = 1 - BM25_B + BM25_B * (fields.tags.length / Math.max(avgLens.tags, 1));
				pseudoTf += W_TAGS * (tf / norm);
			}
		}

		if (fields.body.length > 0) {
			const tf = fieldTermFrequency(qt, fields.body);
			if (tf > 0) {
				const norm = 1 - BM25_B + BM25_B * (fields.body.length / Math.max(avgLens.body, 1));
				pseudoTf += W_BODY * (tf / norm);
			}
		}

		if (pseudoTf <= 0) continue;

		const df = dfMap.get(qt) ?? 1;
		const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
		score += idf * ((pseudoTf * (BM25_K1 + 1)) / (pseudoTf + BM25_K1));
	}

	return score;
}

function buildCorpus(rawState: TaskState, rawSummary: StructuredSummary | null): CachedCorpus {
	const state = normalizeTaskState(rawState);
	const summary = normalizeStructuredSummary(rawSummary, { stateFallback: state });
	const agentMap = buildAgentMap(state.agentMeta);
	const findingMap = new Map(state.findings.map((f) => [f.id, f]));
	const findingIndexMap = buildFindingIndexMap(state.findings);
	const subjectTokens = new Set(tokenize(`${state.title} ${state.prompt}`));

	const knownAgentIds = new Set<string>([
		...(state.agentMeta ?? []).map((m) => m.id),
		...(state.selectedAgents ?? []),
		...(state.agents ?? []).map((a) => a.agent_id),
		...state.findings.map((f) => f.agent_id),
	]);

	const agentMatchers: AgentMatcher[] = [];
	for (const id of knownAgentIds) {
		const phrases = new Set<string>();
		const patterns: RegExp[] = [];
		for (const candidate of [
			id.toLowerCase(),
			getAgentShortLabel(id, agentMap).toLowerCase(),
			getAgentLabel(id, agentMap).toLowerCase(),
		]) {
			if (!candidate || phrases.has(candidate)) continue;
			phrases.add(candidate);
			patterns.push(new RegExp(`\\b${escapeRegExp(candidate)}\\b`, "i"));
		}
		if (patterns.length > 0) {
			agentMatchers.push({ id, patterns });
		}
	}

	return {
		state,
		summary,
		agentMap,
		findingMap,
		findingIndexMap,
		subjectTokens,
		agentMatchers,
	};
}

function getOrBuildBm25Index(corpus: CachedCorpus, state: TaskState, summary: StructuredSummary | null): Bm25Index {
	if (corpus.bm25) return corpus.bm25;
	const { agentMap, findingMap } = corpus;
	const rawDocs: Array<{ meta: Omit<SearchDoc, "score">; fields: FieldIndex }> = [];

	for (const f of state.findings) {
		const shortLabel = getAgentShortLabel(f.agent_id, agentMap);
		const fullLabel = getAgentLabel(f.agent_id, agentMap);
		const refText = f.references.map((r) => `${r.title} ${r.snippet ?? ""}`).join(" ");
		rawDocs.push({
			meta: { kind: "finding", finding: f, agentIds: [f.agent_id] },
			fields: {
				title: buildIndexedField(tokenize(f.title)),
				tags: buildIndexedField(tokenize(`${f.category} ${f.tags.join(" ")} ${f.agent_id} ${shortLabel} ${fullLabel}`)),
				body: buildIndexedField(tokenize(`${f.description} ${refText}`)),
			},
		});
	}

	for (let i = 0; i < state.theses.length; i++) {
		const t = state.theses[i];
		const evidenceAgents = [
			...new Set(t.evidence.map((e) => findingMap.get(e.finding_id)?.agent_id).filter((a): a is string => Boolean(a))),
		];
		const voteAgentLabels = t.votes
			.map((v) => `${v.agent_id} ${getAgentShortLabel(v.agent_id, agentMap)} ${v.vote}`)
			.join(" ");
		const bodyText = [
			t.thesis,
			...t.risks,
			...t.evidence.map((e) => e.reasoning),
			...t.votes.map((v) => v.reasoning),
		].join(" ");
		rawDocs.push({
			meta: {
				kind: "thesis",
				thesis: t,
				thesisIndex: i,
				agentIds: [...new Set([t.created_by, ...evidenceAgents, ...t.votes.map((v) => v.agent_id)])],
			},
			fields: {
				title: buildIndexedField(tokenize(t.title)),
				tags: buildIndexedField(
					tokenize(
						`${t.status} ${getDisplayThesisStatus(t)} ${t.created_by} ${getAgentShortLabel(t.created_by, agentMap)} ${voteAgentLabels}`,
					),
				),
				body: buildIndexedField(tokenize(bodyText)),
			},
		});
	}

	for (const c of state.connections) {
		const fromAgent = findingMap.get(c.from_finding_id)?.agent_id;
		const toAgent = findingMap.get(c.to_finding_id)?.agent_id;
		rawDocs.push({
			meta: {
				kind: "connection",
				connection: c,
				agentIds: [...new Set([c.created_by, fromAgent, toAgent].filter((a): a is string => Boolean(a)))],
			},
			fields: {
				title: buildIndexedField(tokenize(c.relationship)),
				tags: buildIndexedField(
					tokenize(`${c.created_by} ${getAgentShortLabel(c.created_by, agentMap)} ${c.relationship}`),
				),
				body: buildIndexedField(tokenize(c.reasoning)),
			},
		});
	}

	if (summary?.riskMatrix) {
		for (const r of summary.riskMatrix) {
			rawDocs.push({
				meta: {
					kind: "risk",
					agentIds: [],
					riskTitle: r.title,
					riskSeverity: r.severity,
					riskDesc: r.description,
				},
				fields: {
					title: buildIndexedField(tokenize(r.title)),
					tags: buildIndexedField(tokenize(`${r.severity} ${r.source}`)),
					body: buildIndexedField(tokenize(r.description)),
				},
			});
		}
	}

	if (summary?.keyDebates) {
		for (const d of summary.keyDebates) {
			rawDocs.push({
				meta: {
					kind: "debate",
					agentIds: d.agents,
					debateTopic: d.topic,
					debateAgents: d.agents,
					debateResolution: d.resolution,
					debateSummary: d.summary,
				},
				fields: {
					title: buildIndexedField(tokenize(d.topic)),
					tags: buildIndexedField(
						tokenize(`${d.resolution} ${d.agents.map((a) => getAgentShortLabel(a, agentMap)).join(" ")}`),
					),
					body: buildIndexedField(tokenize(d.summary)),
				},
			});
		}
	}

	if (summary?.blindSpots) {
		for (const bs of summary.blindSpots) {
			rawDocs.push({
				meta: {
					kind: "blindSpot",
					agentIds: [...new Set([...bs.coveredBy, ...bs.missedBy])],
					blindSpotTopic: bs.topic,
					blindSpotMissed: bs.missedBy,
					blindSpotImpact: bs.impact,
				},
				fields: {
					title: buildIndexedField(tokenize(bs.topic)),
					tags: buildIndexedField(
						tokenize([...bs.coveredBy, ...bs.missedBy].map((a) => getAgentShortLabel(a, agentMap)).join(" ")),
					),
					body: buildIndexedField(tokenize(bs.impact)),
				},
			});
		}
	}

	if (summary?.reactionDialogues) {
		for (const rd of summary.reactionDialogues) {
			const reacted = rd.reactions.filter((r) => r.status === "reacted");
			if (reacted.length === 0) continue;
			rawDocs.push({
				meta: {
					kind: "reaction",
					agentIds: [rd.findingAgent, ...reacted.map((r) => r.agentId)],
					reactionDialogue: rd,
				},
				fields: {
					title: buildIndexedField(tokenize(rd.findingTitle)),
					tags: buildIndexedField(
						tokenize(
							[rd.findingAgent, ...reacted.map((r) => r.agentId)].map((a) => getAgentShortLabel(a, agentMap)).join(" "),
						),
					),
					body: buildIndexedField(tokenize(reacted.map((r) => r.text).join(" "))),
				},
			});
		}
	}

	const dfMap = new Map<string, number>();
	let titleSum = 0;
	let tagsSum = 0;
	let bodySum = 0;

	for (const d of rawDocs) {
		titleSum += d.fields.title.length;
		tagsSum += d.fields.tags.length;
		bodySum += d.fields.body.length;
		const uniqueTerms = new Set<string>();
		for (const tok of d.fields.title.tf.keys()) uniqueTerms.add(tok);
		for (const tok of d.fields.tags.tf.keys()) uniqueTerms.add(tok);
		for (const tok of d.fields.body.tf.keys()) uniqueTerms.add(tok);
		for (const tok of uniqueTerms) {
			dfMap.set(tok, (dfMap.get(tok) ?? 0) + 1);
		}
	}

	const docCount = Math.max(rawDocs.length, 1);
	const avgLens: FieldAverages = {
		title: titleSum / docCount,
		tags: tagsSum / docCount,
		body: bodySum / docCount,
	};

	const bm25: Bm25Index = { rawDocs, dfMap, avgLens };
	corpus.bm25 = bm25;
	return bm25;
}

function getOrBuildCorpus(state: TaskState, summary: StructuredSummary | null): CachedCorpus {
	if (!isRecord(state)) {
		return buildCorpus(state, summary);
	}
	let bySummary = corpusCache.get(state);
	if (!bySummary) {
		bySummary = new WeakMap<object, CachedCorpus>();
		corpusCache.set(state, bySummary);
	}
	const summaryKey: object = isRecord(summary) ? summary : NO_SUMMARY;
	let corpus = bySummary.get(summaryKey);
	if (!corpus) {
		corpus = buildCorpus(state, summary);
		bySummary.set(summaryKey, corpus);
	}
	return corpus;
}

function detectMentionedAgents(lower: string, matchers: AgentMatcher[]): string[] {
	const matched: Array<{ id: string; pos: number }> = [];
	for (const matcher of matchers) {
		let bestPos = Number.POSITIVE_INFINITY;
		for (const pattern of matcher.patterns) {
			const hit = pattern.exec(lower);
			if (hit && hit.index < bestPos) bestPos = hit.index;
		}
		if (bestPos < Number.POSITIVE_INFINITY) {
			matched.push({ id: matcher.id, pos: bestPos });
		}
	}
	return matched.sort((a, b) => a.pos - b.pos).map((m) => m.id);
}

function remainingTopicTokens(
	queryTokens: string[],
	mentionedAgents: string[],
	agentMap: ReturnType<typeof buildAgentMap>,
): string[] {
	const agentWords = new Set<string>();
	for (const id of mentionedAgents) {
		for (const tok of tokenize(`${id} ${getAgentShortLabel(id, agentMap)} ${getAgentLabel(id, agentMap)}`)) {
			agentWords.add(tok);
		}
	}
	return queryTokens.filter((tok) => !agentWords.has(tok) && !GENERIC_AGENT_INQUIRY_TOKENS.has(tok));
}

function isStrongestThesisQuery(lower: string, queryTokens: string[]): boolean {
	if (
		/\b(strongest|top|best|main|primary|leading|highest[- ]confidence)\b[^?.!]*\bthes(?:is|es)\b|\bthes(?:is|es)\b[^?.!]*\b(strongest|top|best|main|highest[- ]confidence)\b/.test(
			lower,
		)
	) {
		return true;
	}
	if (!/\bthes(?:is|es)\b/.test(lower)) return false;
	const genericThesisTokens = new Set([
		"thesi",
		"thes",
		"explain",
		"evidence",
		"vote",
		"show",
		"detail",
		"key",
		"summary",
	]);
	return queryTokens.length > 0 && queryTokens.every((t) => genericThesisTokens.has(t));
}

function routeOfflineQuestion(
	question: string,
	state: TaskState,
	summary: StructuredSummary | null,
	corpus: CachedCorpus,
): string {
	const trimmed = question.trim();
	if (!trimmed) {
		return answerOverview(state, summary);
	}
	const lower = trimmed.toLowerCase();
	const { agentMap, findingMap, findingIndexMap, subjectTokens, agentMatchers } = corpus;
	const queryTokens = tokenize(trimmed);
	const mentionedAgents = detectMentionedAgents(lower, agentMatchers);

	// 1. Explicit thesis index match(es) — supports single ("T1") and multi-thesis comparison ("Compare T1 and T2")
	const rawThesisRefs = new Map<number, boolean>();
	for (const match of lower.matchAll(/\b(thesis\s*|t)(\d+)\b/g)) {
		const isExplicit = match[1].startsWith("thesis");
		const num = Number.parseInt(match[2], 10);
		if (Number.isSafeInteger(num) && num >= 1) {
			rawThesisRefs.set(num, (rawThesisRefs.get(num) ?? false) || isExplicit);
		}
	}
	const bareThesisTokens = new Set([...rawThesisRefs.keys()].map((n) => `t${n}`));
	const hasDomainTokensOutsideThesisRefs = queryTokens.some(
		(tok) => !bareThesisTokens.has(tok) && !GENERIC_THESIS_REF_TOKENS.has(tok),
	);
	const thesisNums: number[] = [];
	for (const [num, isExplicit] of rawThesisRefs) {
		if (!isExplicit && num > state.theses.length && hasDomainTokensOutsideThesisRefs) {
			continue;
		}
		thesisNums.push(num);
	}
	if (thesisNums.length >= 2) {
		const validEntries: Array<{ thesis: InvestmentThesis; index: number; num: number }> = [];
		const missingNums: number[] = [];
		for (const num of thesisNums) {
			const idx = num - 1;
			if (idx >= 0 && idx < state.theses.length) {
				validEntries.push({ thesis: state.theses[idx], index: idx, num });
			} else {
				missingNums.push(num);
			}
		}
		if (validEntries.length >= 2) {
			return formatThesisComparisonAnswer(validEntries, missingNums, state, findingMap, agentMap, findingIndexMap);
		}
		if (validEntries.length === 1) {
			const detail = formatThesisDetailAnswer(
				validEntries[0].thesis,
				validEntries[0].index,
				findingMap,
				agentMap,
				findingIndexMap,
			);
			return `${detail}\n\nNote: ${missingNums.map((n) => `**T${n}**`).join(", ")} not found (only **${state.theses.length}** synthesized ${state.theses.length === 1 ? "thesis" : "theses"}).`;
		}
		if (state.theses.length === 0) {
			return `None of ${thesisNums.map((n) => `**T${n}**`).join(", ")} were found because this analysis has no synthesized theses yet.`;
		}
		const available = state.theses.map(
			(t, i) => `- **T${i + 1}: ${t.title}** (${pctLabel(t.confidence)} · ${voteSummary(t)})`,
		);
		return [
			`### Theses ${thesisNums.map((n) => `T${n}`).join(", ")} Not Found`,
			`This analysis contains **${state.theses.length}** synthesized ${state.theses.length === 1 ? "thesis" : "theses"}:`,
			...available,
		].join("\n");
	}
	if (thesisNums.length === 1) {
		const rawNum = thesisNums[0];
		const idx = rawNum - 1;
		if (idx >= 0 && idx < state.theses.length) {
			return formatThesisDetailAnswer(state.theses[idx], idx, findingMap, agentMap, findingIndexMap);
		}
		if (state.theses.length === 0) {
			return `Thesis **T${rawNum}** was not found because this analysis has no synthesized theses yet.`;
		}
		const available = state.theses.map(
			(t, i) => `- **T${i + 1}: ${t.title}** (${pctLabel(t.confidence)} · ${voteSummary(t)})`,
		);
		return [
			`### Thesis T${rawNum} Not Found`,
			`This analysis contains **${state.theses.length}** synthesized ${state.theses.length === 1 ? "thesis" : "theses"}:`,
			...available,
		].join("\n");
	}

	const hasComparisonCue =
		/\b(compare|comparison|vs\.?|versus|differ\w*|contrast|between|disagree\w*|agree\w*|clash\w*|align\w*|overlap\w*|diverge\w*|reconcil\w*)\b/.test(
			lower,
		);

	// 1b. Compare all theses when explicitly requested without agent names ("Compare the theses")
	if (state.theses.length >= 2 && mentionedAgents.length === 0 && hasComparisonCue && /\btheses\b/.test(lower)) {
		return formatThesisComparisonAnswer(
			state.theses.map((thesis, index) => ({ thesis, index, num: index + 1 })),
			[],
			state,
			findingMap,
			agentMap,
			findingIndexMap,
		);
	}

	// 2. Multi-agent comparison query (2 specific agents mentioned)
	const topicTokensForAgents = remainingTopicTokens(queryTokens, mentionedAgents, agentMap);
	if (mentionedAgents.length === 2 && (hasComparisonCue || topicTokensForAgents.length === 0)) {
		return answerAgentComparison(
			mentionedAgents[0],
			mentionedAgents[1],
			state,
			summary,
			findingMap,
			agentMap,
			findingIndexMap,
		);
	}

	// 3. Strongest / main thesis intent (never hijacks topical thesis queries)
	if (state.theses.length > 0 && isStrongestThesisQuery(lower, queryTokens)) {
		const bestIdx = selectStrongestThesisIndex(state.theses, findingMap);
		return formatThesisDetailAnswer(state.theses[bestIdx], bestIdx, findingMap, agentMap, findingIndexMap);
	}

	// 3b. Round-by-round convergence / progression intent
	const isConvergenceCue = /\b(converg\w*|across\s+rounds?|round[- ]by[- ]round|progression)\b/.test(lower);
	const convergenceTopicTokens = queryTokens.filter((t) => !GENERIC_CONVERGENCE_TOKENS.has(t) && !subjectTokens.has(t));
	if (isConvergenceCue && mentionedAgents.length === 0 && convergenceTopicTokens.length === 0) {
		return answerConvergence(state, summary, agentMap);
	}

	// 3c. Highest-confidence / top findings intent
	const isTopFindingsCue =
		!/\bthes(?:is|es)\b/.test(lower) &&
		/\b(highest[- ]confidence|top\s+findings?|most\s+confident|strongest\s+findings?)\b/.test(lower);
	const topFindingsTopicTokens = queryTokens.filter(
		(t) => !GENERIC_TOP_FINDINGS_TOKENS.has(t) && !subjectTokens.has(t),
	);
	if (isTopFindingsCue && mentionedAgents.length === 0 && topFindingsTopicTokens.length === 0) {
		return answerTopFindings(state, agentMap, findingIndexMap);
	}

	// 4. Broad disagreement / debate / contradiction intent (only when no specific entity/topic/agent narrows it)
	const isDisagreementCue =
		/\b(disagree\w*|debates?|contradict\w*|conflicts?|challenges?|clash\w*|split|argu\w*)\b/.test(lower);
	const disagreementTopicTokens = queryTokens.filter(
		(t) => !GENERIC_DISAGREEMENT_TOKENS.has(t) && !subjectTokens.has(t),
	);
	if (isDisagreementCue && mentionedAgents.length === 0 && disagreementTopicTokens.length === 0) {
		return answerDisagreements(state, summary, findingMap, agentMap, findingIndexMap);
	}

	// 5. Broad risk / tension / blind spot intent (only when no specific entity/topic/agent narrows it)
	const isRiskCue =
		/\b(risks?|threats?|tensions?|concerns?|blind\s*spots?|downsides?|red\s*flags?|vulnerab\w*|weakness\w*)\b/.test(
			lower,
		);
	const riskTopicTokens = queryTokens.filter((t) => !GENERIC_RISK_TOKENS.has(t) && !subjectTokens.has(t));
	if (isRiskCue && mentionedAgents.length === 0 && riskTopicTokens.length === 0) {
		return answerRisks(state, summary, findingMap, agentMap, findingIndexMap);
	}

	// 6. Broad recommendations / next steps intent (only when no specific entity/topic/agent narrows it)
	const isRecommendationCue =
		/\b(next\s+steps?|recommend\w*|action\s+items?|diligence\s+steps?|verdicts?|should\s+we\s+(?:invest|acquire|buy|proceed)\b)/.test(
			lower,
		);
	const recommendationTopicTokens = queryTokens.filter(
		(t) => !GENERIC_RECOMMENDATION_TOKENS.has(t) && !subjectTokens.has(t),
	);
	if (isRecommendationCue && mentionedAgents.length === 0 && recommendationTopicTokens.length === 0) {
		return answerRecommendations(state, summary, findingMap);
	}

	// 7. Overview / executive summary intent (only when no specific entity/topic/agent narrows it)
	const isOverviewCue = /\b(overview|summary|summarize|headline|takeaway|tl;?dr)\b/.test(lower);
	const overviewTopicTokens = queryTokens.filter((t) => !GENERIC_OVERVIEW_TOKENS.has(t) && !subjectTokens.has(t));
	if (isOverviewCue && mentionedAgents.length === 0 && overviewTopicTokens.length === 0 && queryTokens.length <= 5) {
		return answerOverview(state, summary);
	}

	// 8. Broad single-agent focus query (supports longer agent-scoped phrasings when no specific topic narrows it)
	if (mentionedAgents.length === 1 && topicTokensForAgents.length === 0) {
		return answerAgentFocus(mentionedAgents[0], state, summary, agentMap, findingIndexMap);
	}

	if (queryTokens.length === 0) {
		return answerOverview(state, summary);
	}

	// 9. BM25F weighted field retrieval across the cached knowledge graph + summary corpus
	const { rawDocs, dfMap, avgLens } = getOrBuildBm25Index(corpus, state, summary);
	const mentionedAgentSet = mentionedAgents.length > 0 ? new Set(mentionedAgents) : null;

	const nonAgentRiskTokens = remainingTopicTokens(riskTopicTokens, mentionedAgents, agentMap);
	const nonAgentDisagreementTokens = remainingTopicTokens(disagreementTopicTokens, mentionedAgents, agentMap);
	const nonAgentRecommendationTokens = remainingTopicTokens(recommendationTopicTokens, mentionedAgents, agentMap);
	const retrievalTokens =
		isRiskCue && nonAgentRiskTokens.length > 0
			? nonAgentRiskTokens
			: isDisagreementCue && nonAgentDisagreementTokens.length > 0
				? nonAgentDisagreementTokens
				: isRecommendationCue && nonAgentRecommendationTokens.length > 0
					? nonAgentRecommendationTokens
					: queryTokens;

	const scored: SearchDoc[] = rawDocs
		.map((d) => {
			let score = bm25fScore(retrievalTokens, d.fields, avgLens, dfMap, rawDocs.length);
			if (score > 0 && mentionedAgentSet && d.meta.agentIds.some((id) => mentionedAgentSet.has(id))) {
				score *= 1.35;
			}
			if (score > 0 && isRiskCue && (d.meta.kind === "risk" || d.meta.connection?.relationship === "contradicts")) {
				score *= 1.15;
			}
			if (
				score > 0 &&
				isDisagreementCue &&
				(d.meta.kind === "debate" || d.meta.connection?.relationship === "contradicts")
			) {
				score *= 1.15;
			}
			return { ...d.meta, score };
		})
		.filter((d) => d.score > 0.1)
		.sort((a, b) => b.score - a.score);

	const findingHits = scored.filter((d) => d.kind === "finding" && d.finding).slice(0, 4);
	const thesisHits = scored.filter((d) => d.kind === "thesis" && d.thesis).slice(0, 2);
	const connHits = scored.filter((d) => d.kind === "connection" && d.connection).slice(0, 2);
	const riskHits = scored.filter((d) => d.kind === "risk").slice(0, 2);
	const debateHits = scored.filter((d) => d.kind === "debate").slice(0, 2);
	const blindSpotHits = scored.filter((d) => d.kind === "blindSpot").slice(0, 2);
	const reactionHits = scored.filter((d) => d.kind === "reaction" && d.reactionDialogue).slice(0, 2);

	const totalDirectHits =
		findingHits.length +
		thesisHits.length +
		connHits.length +
		riskHits.length +
		debateHits.length +
		blindSpotHits.length +
		reactionHits.length;

	if (totalDirectHits === 0) {
		const topFindings = [...state.findings].sort((a, b) => b.confidence - a.confidence).slice(0, 3);
		const graphLabel = state.title || state.prompt || "Analysis";
		if (topFindings.length === 0 && !summary?.headline) {
			return `No direct graph matches for "${escapeMarkdownInline(trimmed)}". This **${graphLabel}** knowledge graph has no recorded findings yet.`;
		}
		const lines = [
			`No direct graph matches for "${escapeMarkdownInline(trimmed)}". Here is what this **${graphLabel}** knowledge graph covers instead:`,
		];
		if (summary?.headline) lines.push(`**Headline:** ${summary.headline}`);
		for (const f of topFindings) {
			lines.push(
				`- **${formatFindingTitle(f, findingIndexMap)}** (${getAgentShortLabel(f.agent_id, agentMap)} · R${f.round} · ${pctLabel(f.confidence)})`,
			);
		}
		lines.push("Try asking about specific agents, thesis `T1`, risks, tensions, or recommended next steps.");
		return lines.join("\n");
	}

	// 1-hop graph expansion from top BM25F findings: pull in connected contradictions/supports and citing parent theses
	const topFindingIds = new Set(findingHits.map((h) => h.finding?.id).filter((id): id is string => Boolean(id)));

	const includedThesisIds = new Set(thesisHits.map((h) => h.thesis?.id).filter((id): id is string => Boolean(id)));
	const expandedTheses: Array<{ thesis: InvestmentThesis; index: number; overlap: number }> = [];
	if (topFindingIds.size > 0) {
		for (let i = 0; i < state.theses.length; i++) {
			const t = state.theses[i];
			if (includedThesisIds.has(t.id)) continue;
			const overlap = t.evidence.filter((e) => topFindingIds.has(e.finding_id)).length;
			if (overlap > 0) {
				expandedTheses.push({ thesis: t, index: i, overlap });
			}
		}
		expandedTheses.sort((a, b) => b.overlap - a.overlap || b.thesis.confidence - a.thesis.confidence);
	}

	const includedConnIds = new Set(connHits.map((h) => h.connection?.id).filter((id): id is string => Boolean(id)));
	const expandedConns: Connection[] = [];
	if (topFindingIds.size > 0) {
		const relPriority: Record<Connection["relationship"], number> = {
			contradicts: 3,
			supports: 2,
			amplifies: 1,
			enables: 1,
		};
		const candidates = state.connections.filter(
			(c) => !includedConnIds.has(c.id) && (topFindingIds.has(c.from_finding_id) || topFindingIds.has(c.to_finding_id)),
		);
		candidates.sort((a, b) => {
			const aCross = findingMap.get(a.from_finding_id)?.agent_id !== findingMap.get(a.to_finding_id)?.agent_id ? 1 : 0;
			const bCross = findingMap.get(b.from_finding_id)?.agent_id !== findingMap.get(b.to_finding_id)?.agent_id ? 1 : 0;
			return relPriority[b.relationship] - relPriority[a.relationship] || bCross - aCross || b.strength - a.strength;
		});
		expandedConns.push(...candidates.slice(0, 3));
	}

	const mergedTheses = [
		...thesisHits
			.filter((h): h is SearchDoc & { thesis: InvestmentThesis } => Boolean(h.thesis))
			.map((h) => ({ thesis: h.thesis, index: h.thesisIndex ?? 0 })),
		...expandedTheses.slice(0, 2).map((e) => ({ thesis: e.thesis, index: e.index })),
	].slice(0, 3);

	const mergedConns = [
		...connHits
			.filter((h): h is SearchDoc & { connection: Connection } => Boolean(h.connection))
			.map((h) => h.connection),
		...expandedConns,
	].slice(0, 4);

	const lines: string[] = [];

	const findingsFirst =
		findingHits.length > 0 && (isRiskCue || isDisagreementCue || findingHits[0].score >= (thesisHits[0]?.score ?? 0));

	const pushFindingsSection = () => {
		if (findingHits.length === 0) return;
		lines.push("### Grounded Findings");
		for (const hit of findingHits) {
			const f = hit.finding;
			if (!f) continue;
			const label = getAgentShortLabel(f.agent_id, agentMap);
			lines.push(
				`- **${formatFindingTitle(f, findingIndexMap)}** (${label} · R${f.round} · ${pctLabel(f.confidence)}): ${truncateExcerpt(f.description, 220)}`,
			);
		}
	};

	const pushThesesSection = () => {
		if (mergedTheses.length === 0) return;
		lines.push("### Relevant Theses");
		for (const { thesis: t, index } of mergedTheses) {
			lines.push(
				`- **T${index + 1}: ${t.title}** (${pctLabel(t.confidence)} · ${voteSummary(t)}) — ${truncateExcerpt(t.thesis, 220)}`,
			);
		}
	};

	if (findingsFirst) {
		pushFindingsSection();
		pushThesesSection();
	} else {
		pushThesesSection();
		pushFindingsSection();
	}

	if (mergedConns.length > 0) {
		lines.push("### Related Cross-Agent Links");
		for (const c of mergedConns) {
			const from = findingMap.get(c.from_finding_id);
			const to = findingMap.get(c.to_finding_id);
			const fromTitle = from ? formatFindingTitle(from, findingIndexMap) : "Finding";
			const toTitle = to ? formatFindingTitle(to, findingIndexMap) : "Finding";
			lines.push(
				`- **${getAgentShortLabel(c.created_by, agentMap)}** (${c.relationship} · ${pctLabel(c.strength)}): "${fromTitle}" → "${toTitle}" — ${truncateExcerpt(c.reasoning, 180)}`,
			);
		}
	}

	if (debateHits.length > 0) {
		lines.push("### Related Agent Debates");
		for (const hit of debateHits) {
			const agents = (hit.debateAgents ?? []).map((a) => getAgentShortLabel(a, agentMap)).join(", ");
			lines.push(
				`- **${hit.debateTopic}** (${(hit.debateResolution ?? "unresolved").replace("_", " ")} · ${agents}): ${hit.debateSummary}`,
			);
		}
	}

	if (reactionHits.length > 0) {
		lines.push("### Related Peer Reactions");
		const uniqueQueryTokens = [...new Set(queryTokens)];
		for (const hit of reactionHits) {
			const rd = hit.reactionDialogue;
			if (!rd) continue;
			const reacted = rd.reactions.filter((r) => r.status === "reacted");
			if (reacted.length === 0) continue;
			let topReaction = reacted[0];
			let bestOverlap = -1;
			for (const r of reacted) {
				const rField = buildIndexedField(tokenize(r.text));
				let overlap = 0;
				for (const qt of uniqueQueryTokens) {
					overlap += fieldTermFrequency(qt, rField);
				}
				if (overlap > bestOverlap) {
					bestOverlap = overlap;
					topReaction = r;
				}
			}
			lines.push(
				`- **${getAgentShortLabel(topReaction.agentId, agentMap)}** reacted to "${rd.findingTitle}" (${getAgentShortLabel(rd.findingAgent, agentMap)} R${rd.round}): ${truncateExcerpt(topReaction.text, 180)}`,
			);
		}
	}

	if (riskHits.length > 0) {
		lines.push("### Related Risks");
		for (const hit of riskHits) {
			lines.push(`- **[${(hit.riskSeverity ?? "medium").toUpperCase()}] ${hit.riskTitle}**: ${hit.riskDesc}`);
		}
	}

	if (blindSpotHits.length > 0) {
		lines.push("### Related Blind Spots");
		for (const hit of blindSpotHits) {
			const missed = (hit.blindSpotMissed ?? []).map((a) => getAgentShortLabel(a, agentMap)).join(", ");
			lines.push(`- **${hit.blindSpotTopic}** (missed by ${missed}): ${hit.blindSpotImpact}`);
		}
	}

	return lines.join("\n");
}

export function answerOfflineQuestion(question: string, state: TaskState, summary: StructuredSummary | null): string {
	const safeQuestion = typeof question === "string" ? question : "";
	const corpus = getOrBuildCorpus(state, summary);
	const raw = routeOfflineQuestion(safeQuestion, corpus.state, corpus.summary, corpus);
	return resolveFindingUuidMentions(raw, corpus.state.findings, corpus.findingIndexMap);
}
