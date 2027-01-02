import { buildAgentMap, getAgentShortLabel } from "./agents";
import { computeThesisDetail } from "./compute-thesis-detail";
import {
	buildFindingIndexMap,
	CHALLENGE_RULE_MIN_RATIO,
	computeEmergenceAnalytics,
	resolveFindingUuidMentions,
	type VoteMatrixCell,
} from "./emergence-analytics";
import { formatDuration, getDisplayThesisStatus, humanizeToken, normalizeSafeHttpUrl, pctLabel } from "./format";
import type { StructuredSummary, TaskState } from "./types";

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function stripAsciiControlChars(value: string): string {
	let out = "";
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code > 0x1f && code !== 0x7f) {
			out += value[i];
		}
	}
	return out;
}

function sanitizeInlineText(value: string): string {
	return value
		.replace(/[\r\n]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function escapeTableCell(value: string): string {
	return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function formatMarkdownLink(title: string, url?: string): string {
	const safeLabel = title
		.replace(/[\r\n]+/g, " ")
		.replace(/\\/g, "\\\\")
		.replace(/\[/g, "\\[")
		.replace(/\]/g, "\\]")
		.trim();
	if (!url) return safeLabel;
	const trimmedUrl = normalizeSafeHttpUrl(url);
	if (!trimmedUrl) return safeLabel || "Invalid URL";
	const safeUrl = trimmedUrl
		.replace(/\s+/g, "%20")
		.replace(/\(/g, "%28")
		.replace(/\)/g, "%29")
		.replace(/</g, "%3C")
		.replace(/>/g, "%3E");
	return `[${safeLabel || safeUrl}](${safeUrl})`;
}

function formatChallengeStatus(status: ReturnType<typeof computeEmergenceAnalytics>["challengeStatus"]): string {
	switch (status) {
		case "strong_dissent":
			return "Strong dissent (exceeds 30% rule)";
		case "meets_rule":
			return "Meets 30% challenge rule";
		case "below_rule":
			return "Below 30% challenge rule";
		case "no_votes":
			return "No votes recorded";
	}
}

function formatContradictionAssessment(analytics: ReturnType<typeof computeEmergenceAnalytics>): string {
	if (analytics.totalConnections === 0) {
		return "No links (target 15%–50%)";
	}
	return `Band: ${analytics.contradictionBand} (target 15%–50%)`;
}

function formatVoteCell(cell: VoteMatrixCell): string {
	switch (cell) {
		case "support":
			return "Support";
		case "challenge":
			return "Challenge";
		case "author":
			return "Author";
		case "evidence":
			return "Evidence";
		default:
			return "—";
	}
}

export function slugifyFilename(value: string): string {
	const slug = value
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64)
		.replace(/-+$/g, "");
	if (!slug) return "insight-swarm-analysis";
	return WINDOWS_RESERVED_NAME_RE.test(slug) ? `analysis-${slug}` : slug;
}

export function sanitizeDownloadFilename(filename: string): string {
	if (typeof filename !== "string") return "export.txt";
	let cleaned = stripAsciiControlChars(filename)
		.replace(/[/\\<>:"|?*]/g, "")
		.replace(/^[.\s]+|[.\s]+$/g, "");
	if (!cleaned) return "export.txt";
	const dotIdx = cleaned.indexOf(".");
	const baseName = dotIdx >= 0 ? cleaned.slice(0, dotIdx) : cleaned;
	if (WINDOWS_RESERVED_NAME_RE.test(baseName)) {
		cleaned = `analysis-${cleaned}`;
	}
	return cleaned;
}

export function buildExecutiveBriefMarkdown(state: TaskState, summary: StructuredSummary | null): string {
	const agentMap = buildAgentMap(state.agentMeta);
	const findingIndexMap = buildFindingIndexMap(state.findings);
	const findingById = new Map(state.findings.map((f) => [f.id, f]));
	const analytics = computeEmergenceAnalytics(state, summary);
	const resolve = (text: string) => resolveFindingUuidMentions(text, state.findings, findingIndexMap);

	const title = sanitizeInlineText(state.title || state.prompt || "Analysis Brief");
	const prompt = sanitizeInlineText(state.prompt || "");
	const duration = formatDuration(state.startedAt, state.completedAt);
	const agentLabels = analytics.agentMatrix.map((a) => getAgentShortLabel(a.agentId, agentMap));
	const roundsCompleted = summary?.stats.roundsCompleted ?? analytics.roundMaturity.length;

	const lines: string[] = [
		`# ${title}`,
		"",
		`- **Prompt:** ${prompt}`,
		`- **Task ID:** \`${state.taskId}\``,
		`- **Status:** ${state.status}`,
		`- **Specialist Agents (${agentLabels.length}):** ${agentLabels.join(", ") || "None"}`,
	];
	if (duration) lines.push(`- **Duration:** ${duration}`);
	if (state.completedAt) lines.push(`- **Completed:** ${state.completedAt}`);

	lines.push("", "## Executive Verdict", "");
	if (summary) {
		lines.push(`**${sanitizeInlineText(resolve(summary.headline))}**`, "", resolve(summary.overview));
	} else {
		const topThesis = [...state.theses].sort((a, b) => b.confidence - a.confidence)[0];
		lines.push(
			topThesis
				? `**Lead Thesis (${pctLabel(topThesis.confidence)} confidence):** ${sanitizeInlineText(topThesis.title)}`
				: `**Analysis Snapshot:** ${state.findings.length} findings across ${roundsCompleted} rounds.`,
		);
		if (topThesis) {
			lines.push("", resolve(topThesis.thesis));
		}
	}

	lines.push(
		"",
		"## Emergence & Debate Telemetry",
		"",
		"| Metric | Value | Assessment |",
		"| --- | --- | --- |",
		`| Cross-Agent Connection Rate | ${pctLabel(analytics.crossAgentConnectionRate)} (${analytics.crossAgentCount}/${analytics.totalConnections}) | Inter-disciplinary graph synthesis |`,
		`| Challenge Vote Ratio | ${pctLabel(analytics.challengeVoteRatio)} (${analytics.challengeVotes}/${analytics.totalVotes}) | ${formatChallengeStatus(analytics.challengeStatus)} (min ${pctLabel(CHALLENGE_RULE_MIN_RATIO)}) |`,
		`| Contradiction Ratio | ${pctLabel(analytics.contradictionRatio)} (${analytics.contradictionCount}/${analytics.totalConnections}) | ${formatContradictionAssessment(analytics)} |`,
		`| Knowledge Graph Scale | ${state.findings.length} findings · ${state.connections.length} connections · ${state.theses.length} theses | ${roundsCompleted} rounds completed |`,
	);

	lines.push("", "## Synthesized Theses", "");
	if (state.theses.length === 0) {
		lines.push("No investment theses were synthesized in this analysis.", "");
	} else {
		const relevanceOrder = { primary: 0, supporting: 1, contextual: 2 };
		for (let i = 0; i < state.theses.length; i++) {
			const thesis = state.theses[i];
			const detail = computeThesisDetail(state, thesis.id);
			const support = thesis.votes.filter((v) => v.vote === "support").length;
			const challenge = thesis.votes.filter((v) => v.vote === "challenge").length;
			const convergence = detail?.emergence_score ?? 0;

			lines.push(
				`### T${i + 1}: ${sanitizeInlineText(thesis.title)}`,
				"",
				`**Confidence:** ${pctLabel(thesis.confidence)} · **Status:** ${getDisplayThesisStatus(thesis)} · **Convergence:** ${convergence} distinct agents · **Author:** ${getAgentShortLabel(thesis.created_by, agentMap)} · **Votes:** ${support} support / ${challenge} challenge`,
			);
			if (thesis.market_size || thesis.timing) {
				const extra: string[] = [];
				if (thesis.market_size) {
					const formattedMarketSize = sanitizeInlineText(humanizeToken(thesis.market_size));
					if (formattedMarketSize) extra.push(`**Market Size:** ${formattedMarketSize}`);
				}
				if (thesis.timing) {
					const formattedTiming = sanitizeInlineText(humanizeToken(thesis.timing));
					if (formattedTiming) extra.push(`**Timing:** ${formattedTiming}`);
				}
				if (extra.length > 0) lines.push(extra.join(" · "));
			}
			lines.push("", resolve(thesis.thesis));

			const orderedEvidence = [...thesis.evidence].sort(
				(a, b) => (relevanceOrder[a.relevance] ?? 3) - (relevanceOrder[b.relevance] ?? 3),
			);

			if (orderedEvidence.length > 0) {
				lines.push("", "#### Evidence Chain", "");
				for (const item of orderedEvidence) {
					const finding = findingById.get(item.finding_id);
					if (!finding) continue;
					const idx = findingIndexMap.get(finding.id);
					const prefix = idx !== undefined ? `#${idx}` : finding.id;
					const agentName = getAgentShortLabel(finding.agent_id, agentMap);
					const reason = sanitizeInlineText(resolve(item.reasoning || finding.description));
					lines.push(
						`- **[${item.relevance.toUpperCase()}] ${prefix} ${sanitizeInlineText(finding.title)}** (${agentName} · R${finding.round} · ${pctLabel(finding.confidence)}): ${reason}`,
					);

					const chain = detail?.reactionChains[finding.id];
					if (chain && chain.length > 0) {
						const ancestors = chain
							.map((anc) => {
								const ancIdx = findingIndexMap.get(anc.id);
								return `${ancIdx !== undefined ? `#${ancIdx} ` : ""}${sanitizeInlineText(anc.title)} (${getAgentShortLabel(anc.agent_id, agentMap)} R${anc.round})`;
							})
							.join(" ← ");
						lines.push(`  - *Reaction lineage:* ← ${ancestors}`);
					}

					if (finding.references.length > 0) {
						const refs = finding.references
							.slice(0, 3)
							.map((ref) => formatMarkdownLink(ref.title, ref.url))
							.join("; ");
						lines.push(`  - *Sources:* ${refs}`);
					}
				}
			}

			if (thesis.votes.length > 0) {
				lines.push("", "#### Agent Votes", "");
				for (const v of thesis.votes) {
					const cited = (v.supporting_evidence ?? [])
						.map((id) => {
							const idx = findingIndexMap.get(id);
							return idx !== undefined ? `#${idx}` : null;
						})
						.filter((x): x is string => x !== null);
					const citeSuffix = cited.length > 0 ? ` (cites ${cited.join(", ")})` : "";
					lines.push(
						`- **${getAgentShortLabel(v.agent_id, agentMap)}** — **${v.vote.toUpperCase()}**${citeSuffix}: ${sanitizeInlineText(resolve(v.reasoning))}`,
					);
				}
			}

			if (thesis.risks.length > 0) {
				lines.push("", "#### Thesis Risks", "");
				for (const risk of thesis.risks) {
					lines.push(`- ${sanitizeInlineText(resolve(risk))}`);
				}
			}
			lines.push("");
		}
	}

	if (analytics.thesisVoteMatrix.length > 0 && analytics.agentMatrix.length > 0) {
		lines.push("## Thesis × Agent Vote Matrix", "");
		const agentCols = analytics.agentMatrix.map((a) => escapeTableCell(getAgentShortLabel(a.agentId, agentMap)));
		lines.push(`| Thesis | ${agentCols.join(" | ")} | Tally |`);
		lines.push(`| --- | ${agentCols.map(() => "---").join(" | ")} | --- |`);
		for (const row of analytics.thesisVoteMatrix) {
			const cellVals = analytics.agentMatrix.map((a) => formatVoteCell(row.cells[a.agentId] ?? null));
			lines.push(
				`| ${escapeTableCell(resolve(`${row.label}: ${row.title}`))} | ${cellVals.join(" | ")} | ${row.supportCount}↑ / ${row.challengeCount}↓ |`,
			);
		}
		lines.push("");
	}

	lines.push("## Strongest Contradictions", "");
	if (analytics.strongestContradictions.length === 0) {
		lines.push("No direct contradictions were recorded in the knowledge graph.");
	} else {
		for (const c of analytics.strongestContradictions) {
			const idxA = c.findingA.index !== null ? `#${c.findingA.index} ` : "";
			const idxB = c.findingB.index !== null ? `#${c.findingB.index} ` : "";
			const agentA = getAgentShortLabel(c.findingA.agent, agentMap);
			const agentB = getAgentShortLabel(c.findingB.agent, agentMap);
			const scope = c.isCrossAgent ? "cross-agent" : "same-agent";
			const roundTag = c.round > 0 ? ` · R${c.round}` : "";
			lines.push(
				`- **${idxA}${sanitizeInlineText(c.findingA.title)}** (${agentA}) vs **${idxB}${sanitizeInlineText(c.findingB.title)}** (${agentB}) [${pctLabel(c.strength)} · ${scope}${roundTag}]: ${sanitizeInlineText(c.reasoning)}`,
			);
		}
	}

	lines.push("", "## Risk Matrix", "");
	const severityOrder = { high: 0, medium: 1, low: 2 };
	if (summary?.riskMatrix && summary.riskMatrix.length > 0) {
		const sorted = [...summary.riskMatrix].sort(
			(a, b) => (severityOrder[a.severity] ?? 3) - (severityOrder[b.severity] ?? 3),
		);
		for (const r of sorted) {
			lines.push(
				`- **[${r.severity.toUpperCase()}] ${sanitizeInlineText(resolve(r.title))}**: ${sanitizeInlineText(resolve(r.description))}`,
			);
		}
	} else {
		const fallbackRisks = state.theses.flatMap((t, idx) => t.risks.map((risk) => ({ label: `T${idx + 1}`, risk })));
		if (fallbackRisks.length > 0) {
			for (const item of fallbackRisks) {
				lines.push(`- **${item.label}**: ${sanitizeInlineText(resolve(item.risk))}`);
			}
		} else {
			lines.push("No explicit risk items recorded.");
		}
	}

	lines.push("", "## Prioritized Next Steps", "");
	if (summary?.recommendations && summary.recommendations.length > 0) {
		const sorted = [...summary.recommendations].sort(
			(a, b) => (severityOrder[a.priority] ?? 3) - (severityOrder[b.priority] ?? 3),
		);
		for (const rec of sorted) {
			const detail = rec.reasoning ? ` — ${sanitizeInlineText(resolve(rec.reasoning))}` : "";
			lines.push(`- **[${rec.priority.toUpperCase()}] ${sanitizeInlineText(resolve(rec.action))}**${detail}`);
		}
	} else if (state.theses.length > 0) {
		for (const risk of state.theses[0].risks.slice(0, 5)) {
			lines.push(`- Validate and mitigate: ${sanitizeInlineText(resolve(risk))}`);
		}
	} else {
		lines.push("Review top findings and unresolved contradictions prior to capital commitment.");
	}

	lines.push("", "## Blind Spots", "");
	if (summary?.blindSpots && summary.blindSpots.length > 0) {
		for (const bs of summary.blindSpots) {
			const covered = bs.coveredBy.map((a) => getAgentShortLabel(a, agentMap)).join(", ");
			const missed = bs.missedBy.map((a) => getAgentShortLabel(a, agentMap)).join(", ");
			lines.push(
				`- **${sanitizeInlineText(bs.topic)}** (covered by ${covered || "none"}; missed by ${missed || "none"}): ${sanitizeInlineText(resolve(bs.impact))}`,
			);
		}
	} else if (summary?.tagOverlap?.blindSpotTags && summary.tagOverlap.blindSpotTags.length > 0) {
		for (const tag of summary.tagOverlap.blindSpotTags.slice(0, 6)) {
			lines.push(
				`- **${sanitizeInlineText(tag.tag)}** — covered exclusively by ${getAgentShortLabel(tag.agent, agentMap)} (${tag.findingCount} findings)`,
			);
		}
	} else {
		lines.push("No analytical blind spots recorded.");
	}

	lines.push("", "## Key Sources", "");
	const sourceMap = new Map<string, { title: string; url?: string; citedBy: Set<string> }>();
	if (summary?.sources) {
		for (const src of summary.sources) {
			const safeUrl = normalizeSafeHttpUrl(src.url);
			const safeTitle = sanitizeInlineText(src.title ?? "") || (safeUrl ?? "");
			const key = safeUrl || safeTitle;
			if (!key) continue;
			const entry = sourceMap.get(key) ?? { title: safeTitle, url: safeUrl, citedBy: new Set<string>() };
			for (const a of src.citedBy) entry.citedBy.add(getAgentShortLabel(a, agentMap));
			sourceMap.set(key, entry);
		}
	}
	for (const f of state.findings) {
		const shortAgent = getAgentShortLabel(f.agent_id, agentMap);
		for (const ref of f.references) {
			const safeUrl = normalizeSafeHttpUrl(ref.url);
			const safeTitle = sanitizeInlineText(ref.title ?? "") || (safeUrl ?? "");
			const key = safeUrl || safeTitle;
			if (!key) continue;
			const entry = sourceMap.get(key) ?? { title: safeTitle, url: safeUrl, citedBy: new Set() };
			entry.citedBy.add(shortAgent);
			sourceMap.set(key, entry);
		}
	}

	if (sourceMap.size === 0) {
		lines.push("No external references recorded.");
	} else {
		for (const src of sourceMap.values()) {
			const label = formatMarkdownLink(src.title, src.url);
			const citers = [...src.citedBy].join(", ");
			lines.push(`- ${label}${citers ? ` — cited by ${citers}` : ""}`);
		}
	}

	return `${lines.join("\n").trim()}\n`;
}

export interface AnalysisExportPayload {
	schemaVersion: 1;
	exportedAt: string;
	task: {
		taskId: string;
		title: string;
		prompt: string;
		status: TaskState["status"];
		selectedAgents: string[];
		startedAt: string | null;
		completedAt: string | null;
		agentMeta: NonNullable<TaskState["agentMeta"]>;
	};
	emergence: ReturnType<typeof computeEmergenceAnalytics>;
	summary: StructuredSummary | null;
	graph: {
		findings: TaskState["findings"];
		connections: TaskState["connections"];
		theses: TaskState["theses"];
	};
}

export function buildAnalysisExportJson(state: TaskState, summary: StructuredSummary | null): string {
	const payload: AnalysisExportPayload = {
		schemaVersion: 1,
		exportedAt: new Date().toISOString(),
		task: {
			taskId: state.taskId,
			title: state.title,
			prompt: state.prompt,
			status: state.status,
			selectedAgents:
				state.selectedAgents && state.selectedAgents.length > 0
					? state.selectedAgents
					: (state.agentMeta ?? []).map((m) => m.id),
			startedAt: state.startedAt,
			completedAt: state.completedAt,
			agentMeta: state.agentMeta ?? [],
		},
		emergence: computeEmergenceAnalytics(state, summary),
		summary,
		graph: {
			findings: state.findings,
			connections: state.connections,
			theses: state.theses,
		},
	};
	return JSON.stringify(payload, null, 2);
}

export function downloadTextFile(filename: string, content: string, mimeType = "text/plain;charset=utf-8"): boolean {
	if (
		typeof document === "undefined" ||
		!document.body ||
		typeof URL === "undefined" ||
		typeof URL.createObjectURL !== "function"
	) {
		return false;
	}
	let objectUrl: string | null = null;
	let anchor: HTMLAnchorElement | null = null;
	try {
		const blob = new Blob([content], { type: mimeType });
		objectUrl = URL.createObjectURL(blob);
		anchor = document.createElement("a");
		anchor.href = objectUrl;
		anchor.download = sanitizeDownloadFilename(filename);
		anchor.style.display = "none";
		document.body.appendChild(anchor);
		anchor.click();
		return true;
	} catch {
		return false;
	} finally {
		if (anchor?.parentNode) {
			anchor.parentNode.removeChild(anchor);
		}
		if (objectUrl && typeof URL.revokeObjectURL === "function") {
			const urlToRevoke = objectUrl;
			setTimeout(() => {
				URL.revokeObjectURL(urlToRevoke);
			}, 1000);
		}
	}
}
