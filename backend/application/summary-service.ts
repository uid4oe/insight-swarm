// ── Summary Service ──────────────────────────────────────────────────────────
// Application-level service for generating structured task summaries.
// Owns the full lifecycle: dedup tracking, persistence, LLM generation, validation.

import { z } from 'zod';
import type { AgentDefinition } from '../../shared/agent-definitions.js';
import { AGENT_DEFINITION_MAP } from '../../shared/agent-definitions.js';
import type { CircuitBreakerPort } from '../domain/ports/circuit-breaker.js';
import type { KnowledgeGraphDB } from '../domain/ports/knowledge-graph.js';
import type { Logger } from '../domain/ports/logger.js';
import type { RateLimiter } from '../domain/ports/rate-limiter.js';
import type {
	ActivityEntry,
	AgentId,
	ComputedAnalytics,
	Connection,
	Finding,
	InvestmentThesis,
	LlmSummaryOutput,
	Reaction,
	StructuredSummary,
} from '../domain/types.js';
import { adkGenerate } from './agents/adk-generate.js';
import {
	buildAgentBreakdown,
	buildAgentEvolution,
	buildConfidenceDistribution,
	buildConversationThreads,
	buildDisagreementScore,
	buildEvidenceChains,
	buildReactionDialogues,
	buildRiskMatrix,
	buildSources,
	buildTagOverlap,
	buildTensionMap,
	computeThesisConsensus,
} from './summary-analytics.js';
import { extractJson } from './utils.js';

// ── Precomputed Analytics ────────────────────────────────────────────────────

function computeSummaryAnalytics(
	findings: Finding[],
	connections: Connection[],
	theses: InvestmentThesis[],
	allReactions: (Reaction & { finding: Finding })[],
	agentDefMap?: Map<string, AgentDefinition>,
): ComputedAnalytics {
	const uniqueAgents = new Set(findings.map((f) => f.agent_id));
	const findingMap = new Map(findings.map((f) => [f.id, f]));
	let crossAgentConns = 0;
	for (const c of connections) {
		const from = findingMap.get(c.from_finding_id);
		const to = findingMap.get(c.to_finding_id);
		if (from && to && from.agent_id !== to.agent_id) crossAgentConns++;
	}
	const maxRound = findings.reduce((max, f) => Math.max(max, f.round), 0);

	const tensionMap = buildTensionMap(connections, findings);
	const conversationThreads = buildConversationThreads(findings);

	let reactionsCompleted = 0;
	let reactionsSkipped = 0;
	for (const r of allReactions) {
		if (r.status === 'reacted') reactionsCompleted++;
		else if (r.status === 'skipped') reactionsSkipped++;
	}

	return {
		stats: {
			findings: findings.length,
			connections: connections.length,
			theses: theses.length,
			agentsActive: uniqueAgents.size,
			roundsCompleted: maxRound,
			crossAgentConnectionRate: connections.length > 0 ? crossAgentConns / connections.length : 0,
			reactionsTotal: allReactions.length,
			reactionsCompleted,
			reactionsSkipped,
			conversationThreads: conversationThreads.length,
		},
		evidenceChains: buildEvidenceChains(findings, connections, theses),
		tensionMap,
		riskMatrix: buildRiskMatrix(findings, theses, tensionMap),
		confidenceDistribution: buildConfidenceDistribution(findings, theses),
		disagreementScore: buildDisagreementScore(theses, tensionMap),
		agentBreakdown: buildAgentBreakdown(findings, connections, theses, agentDefMap),
		sources: buildSources(findings),
		reactionDialogues: buildReactionDialogues(allReactions, findings),
		conversationThreads,
		tagOverlap: buildTagOverlap(findings),
		agentEvolution: buildAgentEvolution(findings, allReactions),
	};
}

// ── Prompt builder ───────────────────────────────────────────────────────────

function buildSummaryPrompt(
	prompt: string,
	findings: Finding[],
	questions: Finding[],
	connections: Connection[],
	theses: InvestmentThesis[],
	activityLog: ActivityEntry[],
	analytics: ComputedAnalytics,
	agentDefMap?: Map<string, AgentDefinition>,
): string {
	const effectiveDefMap = agentDefMap ?? AGENT_DEFINITION_MAP;
	const findingMap = new Map(findings.map((f) => [f.id, f]));
	const uniqueAgentIds = [...new Set(findings.map((f) => f.agent_id))];
	const agentIdsStr = uniqueAgentIds.map((a) => `"${a}"`).join(', ');
	const maxRound = analytics.stats.roundsCompleted;

	// ── Agent Roles & Per-Agent Stats (from precomputed analytics) ─────────
	const agentRoleLines = uniqueAgentIds.map((id) => {
		const def = effectiveDefMap.get(id);
		if (def) return `  ${id} (${def.label}): ${def.description}`;
		return `  ${id}: Research analyst`;
	});

	const agentStats = analytics.agentBreakdown.map(
		(b) =>
			`  ${b.agentId}: ${b.findingsCount} findings (avg ${Math.round(b.avgConfidence * 100)}% confidence), ${b.connectionsCount} connections, ${b.thesesCreated} theses. Categories: ${b.categories.join(', ') || 'none'}`,
	);

	// ── Connection type distribution ─────────────────────────────────────────
	const connTypeCounts: Record<string, number> = {};
	for (const c of connections) {
		connTypeCounts[c.relationship] = (connTypeCounts[c.relationship] || 0) + 1;
	}
	const connDistStr = Object.entries(connTypeCounts)
		.map(([rel, count]) => `${rel}: ${count}`)
		.join(', ');
	const crossAgentRate = Math.round(analytics.stats.crossAgentConnectionRate * 100);

	// ── Round-by-round narrative with full context ────────────────────────────
	const findingsByRound = new Map<number, Finding[]>();
	for (const f of findings) {
		const arr = findingsByRound.get(f.round) || [];
		arr.push(f);
		findingsByRound.set(f.round, arr);
	}
	const connectionsByRound = new Map<number, Connection[]>();
	for (const c of connections) {
		const arr = connectionsByRound.get(c.round) || [];
		arr.push(c);
		connectionsByRound.set(c.round, arr);
	}

	const roundNarratives: string[] = [];
	for (const [round, roundFindings] of [...findingsByRound.entries()].sort((a, b) => a[0] - b[0])) {
		const lines: string[] = [`ROUND ${round}:`];

		for (const f of roundFindings) {
			const tags = f.tags.length > 0 ? ` [${f.tags.join(', ')}]` : '';
			const category = f.category !== 'general' ? ` {${f.category}}` : '';
			const parentNote = f.parent_finding_id
				? ` (reaction to "${findingMap.get(f.parent_finding_id)?.title ?? '?'}" by ${findingMap.get(f.parent_finding_id)?.agent_id ?? '?'})`
				: '';

			const refs =
				f.references.length > 0
					? ` Sources: ${f.references.map((r) => (r.url ? `[${r.title}](${r.url})` : r.title)).join(', ')}`
					: '';

			lines.push(
				`  ${f.agent_id} found${category}: "${f.title}" (${Math.round(f.confidence * 100)}%)${tags}${parentNote}`,
			);
			lines.push(`    → ${f.description}${refs}`);
		}

		for (const c of connectionsByRound.get(round) ?? []) {
			const from = findingMap.get(c.from_finding_id);
			const to = findingMap.get(c.to_finding_id);
			if (from && to) {
				const crossAgent = from.agent_id !== to.agent_id ? ' [CROSS-AGENT]' : '';
				lines.push(
					`  ${c.created_by} connected "${from.title}" (${from.agent_id}) → "${to.title}" (${to.agent_id}): ${c.relationship} (${Math.round(c.strength * 100)}%)${crossAgent} — ${c.reasoning}`,
				);
			}
		}

		roundNarratives.push(lines.join('\n'));
	}

	// ── Theses with full voting and evidence context ─────────────────────────
	const thesisLines = theses.map((t) => {
		const supportCount = t.votes.filter((v) => v.vote === 'support').length;
		const challengeCount = t.votes.filter((v) => v.vote === 'challenge').length;
		const evidenceAgents = new Set(t.evidence.map((e) => findingMap.get(e.finding_id)?.agent_id).filter(Boolean));
		const voteDetails = t.votes.map((v) => `${v.agent_id} ${v.vote}s: "${v.reasoning}"`).join('; ');
		const evidenceDetails = t.evidence
			.map((e) => {
				const f = findingMap.get(e.finding_id);
				return f ? `[${e.relevance}] "${f.title}" by ${f.agent_id}: ${e.reasoning}` : null;
			})
			.filter(Boolean)
			.join('; ');

		const extras: string[] = [];
		if (t.market_size) extras.push(`Market size: ${t.market_size}`);
		if (t.timing) extras.push(`Timing: ${t.timing}`);
		if (t.risks.length > 0) extras.push(`Identified risks: ${t.risks.join('; ')}`);
		const extrasStr = extras.length > 0 ? ` | ${extras.join(' | ')}` : '';

		return `"${t.title}" by ${t.created_by} (${Math.round(t.confidence * 100)}%, ${evidenceAgents.size}-agent convergence) — ${supportCount} support, ${challengeCount} challenge. Votes: ${voteDetails || 'none'}. Evidence: ${evidenceDetails || 'none'}. Thesis: ${t.thesis}${extrasStr}`;
	});

	// ── Key interactions from the activity log ────────────────────────────────
	const interactionTypes = new Set([
		'react_to_finding',
		'thesis_challenge',
		'post_question',
		'create_thesis',
		'find_tensions',
	]);
	const keyInteractions = activityLog.filter((a) => interactionTypes.has(a.action));
	const interactionLines =
		keyInteractions.length > 0
			? keyInteractions.map((a) => `  R${a.round} ${a.agent_id} [${a.action}]: ${a.summary}`)
			: ['  (No interactions logged)'];

	// ── Questions between agents ─────────────────────────────────────────────
	const questionById = new Map<string, Finding>();
	for (const f of findings) {
		if (f.category === 'question') questionById.set(f.id, f);
	}
	for (const q of questions) {
		if (q.category === 'question') questionById.set(q.id, q);
	}
	const questionLines = [...questionById.values()].map(
		(q) => `  R${q.round} ${q.agent_id} asked: "${q.title}" — ${q.description.slice(0, 150)}`,
	);

	// ── Reaction Dialogues & Skipped Reactions (from precomputed analytics) ──
	const reactionDialogueLines: string[] = [];
	const skippedReactionLines: string[] = [];
	for (const dialogue of analytics.reactionDialogues) {
		const reacted = dialogue.reactions.filter((r) => r.status === 'reacted' && r.text);
		if (reacted.length > 0) {
			reactionDialogueLines.push(
				`  Finding: "${dialogue.findingTitle}" by ${dialogue.findingAgent} (R${dialogue.round})`,
				...reacted.map((r) => `    → ${r.agentId} reacted: "${r.text.slice(0, 300)}"`),
			);
		}
		for (const r of dialogue.reactions) {
			if (r.status === 'skipped' && r.text && skippedReactionLines.length < 20) {
				skippedReactionLines.push(
					`  ${r.agentId} skipped "${dialogue.findingTitle}" by ${dialogue.findingAgent}: "${r.text.slice(0, 150)}"`,
				);
			}
		}
	}

	// ── Conversation Chains (from precomputed analytics) ─────────────────────
	const conversationChainLines: string[] = [];
	for (const thread of analytics.conversationThreads) {
		conversationChainLines.push(`  ROOT: "${thread.rootTitle}" by ${thread.rootAgent} (R${thread.round})`);
		for (const reply of thread.replies) {
			const indent = '  '.repeat(Math.max(0, reply.depth - 1));
			conversationChainLines.push(
				`    ${indent}└─ "${reply.title}" by ${reply.agent} (R${reply.round}, ${Math.round(reply.confidence * 100)}%)`,
			);
		}
	}

	// ── Cross-Agent Tag Analysis (from precomputed analytics) ────────────────
	const sharedTagLines = analytics.tagOverlap.sharedTags.map(
		(t) => `  "${t.tag}": covered by ${t.agents.join(', ')} (${t.findingCount} findings)`,
	);
	const uniqueTagLines = analytics.tagOverlap.blindSpotTags.map(
		(t) => `  "${t.tag}": only covered by ${t.agent} (${t.findingCount} findings)`,
	);

	return `You are an analyst producing a multi-perspective verdict from a multi-agent research analysis.

The user's original research request was: "${prompt}"

=== AGENT ROLES ===
${uniqueAgentIds.length} AI agents collaborated over ${maxRound} rounds. Each has a specific analytical perspective:
${agentRoleLines.join('\n')}

=== PER-AGENT CONTRIBUTION STATS ===
${agentStats.join('\n')}

=== CONNECTION NETWORK ===
${connections.length} total connections (${connDistStr}). Cross-agent rate: ${crossAgentRate}%.

=== ROUND-BY-ROUND TIMELINE ===
${roundNarratives.join('\n\n')}

=== KEY INTERACTIONS (reactions, challenges, questions) ===
${interactionLines.join('\n')}
${questionLines.length > 0 ? `\n=== INTER-AGENT QUESTIONS ===\n${questionLines.join('\n')}` : ''}

=== REACTION DIALOGUES (how agents responded to each other's findings) ===
${reactionDialogueLines.length > 0 ? reactionDialogueLines.join('\n') : '  (No reaction dialogues)'}

=== SKIPPED REACTIONS (what agents chose NOT to engage with) ===
${skippedReactionLines.length > 0 ? skippedReactionLines.join('\n') : '  (No skipped reactions)'}

=== CONVERSATION CHAINS (threaded cross-agent dialogues via follow-up findings) ===
${conversationChainLines.length > 0 ? conversationChainLines.join('\n') : '  (No cross-agent conversation chains)'}

=== CROSS-AGENT TAG ANALYSIS ===
Shared tags (hidden consensus — multiple agents investigated same topic):
${sharedTagLines.length > 0 ? sharedTagLines.join('\n') : '  (No shared tags)'}
Unique tags (potential blind spots — only one agent covered this):
${uniqueTagLines.length > 0 ? uniqueTagLines.join('\n') : '  (No unique tags)'}

=== THESES PROPOSED ===
${thesisLines.join('\n')}

Return a JSON object (no markdown, no code fences) with exactly this structure:

{
  "headline": "A concrete verdict or conclusion (max 15 words) — state a position, not a topic. e.g. 'Strong buy with execution risk: valuation justified if unit economics hold' NOT 'Analysis of company growth prospects'",
  "overview": "2-4 sentence executive verdict. Lead with the bottom-line conclusion (recommend/caution/conditional). Then state the strongest bull case and the most critical risk. End with the single most important unresolved question.",
  "narrative": [
    {
      "round": 1,
      "agent": "${uniqueAgentIds[0] ?? 'agent'}",
      "action": "Short verb phrase describing what the agent did",
      "detail": "One sentence: what they found AND what it means for the decision",
      "relatedAgents": []
    }
  ],
  "themes": [
    {"name": "Short theme name", "description": "One sentence stating the implication, not just the topic", "agents": [${agentIdsStr}]}
  ],
  "theses": [
    {"title": "Thesis title", "confidence": 0.8, "consensus": "strong", "oneLiner": "State the implication: what this means for the decision and why, not a neutral description"}
  ],
  "recommendations": [
    {"action": "CONCRETE next step: who should do what, by when, and what decision it informs. e.g. 'Verify the key claims by consulting primary sources before making a commitment' NOT 'Consider reviewing the data'", "priority": "high", "reasoning": "Which specific findings or theses drive this recommendation and what risk it mitigates"}
  ],
  "keyDebates": [
    {"topic": "Short debate topic", "agents": [${agentIdsStr}], "summary": "State both sides concretely: Agent X argued [specific claim] while Agent Y countered [specific counter-evidence]. Include the key data points, the specific challenges, and what evidence was cited.", "resolution": "resolved or unresolved or partially_resolved"}
  ],
  "collaborationHighlights": [
    {"type": "reaction_dialogue or blind_spot or hidden_consensus or stance_shift", "agents": [${agentIdsStr}], "summary": "Concrete description of what happened between agents — quote actual reactions or findings where possible", "round": 1, "significance": "high or medium or low"}
  ],
  "blindSpots": [
    {"topic": "What was missed or under-investigated", "coveredBy": [${agentIdsStr}], "missedBy": [${agentIdsStr}], "impact": "Concrete impact: what decision risk does this blind spot create?"}
  ]
}

NARRATIVE RULES:
- The narrative array tells the story of how agents collaborated to reach the verdict.
- Include 10-20 entries covering the key moments across all ${maxRound} rounds.
- Focus on INTERACTIONS: when agents reacted to each other's findings, when challenges were made, when agents linked findings across domains, when questions were posted, and when theses emerged from multiple agents' work.
- Use the activity log and agent roles to understand WHY agents made certain connections or challenges.
- Use "relatedAgents" to track which agents influenced each action.
- Order chronologically by round, then by the natural flow of research → reaction → connection → thesis.
- Use the agents' actual finding titles and descriptions. Don't make things up.
- Each "detail" must state the SO WHAT — what the finding means for the decision, not just what was found.

CONTENT RULES:
- NEVER use neutral paraphrasing. Every sentence must state a concrete claim, verdict, or implication.
- BAD: "The analysis revealed several financial considerations" — GOOD: "Unit economics are unsustainable: CAC exceeds LTV by 2.3x with no clear path to improvement"
- BAD: "Regulatory factors were examined" — GOOD: "GDPR exposure is the top dealbreaker: no DPA in place, €20M fine risk"
- BAD: "Consider further analysis" — GOOD: "Commission independent verification of key claims — 3 of 5 cited advantages lack supporting evidence"
- recommendations: 3-5 SPECIFIC actions. Each must name what to do, who does it, what it validates, and what decision it gates. "Further research" is NOT a recommendation — name the exact research.
- themes: 3-5 max. Each theme should span multiple agents. State the implication, not just the topic.
- theses: Include ALL theses from the analysis. consensus is "strong" (mostly support), "mixed" (split), or "contested" (mostly challenge).
- keyDebates: 0-4 entries. Include ONLY genuine disagreements where agents challenged each other with specific evidence. Use the activity log for thesis_challenge events and contradicts connections. Do NOT manufacture debates — if agents largely agreed, return an empty array. Resolution values: "resolved" (agents converged), "unresolved" (still in tension), "partially_resolved" (some aspects settled, others open).

COLLABORATION RULES:
- collaborationHighlights: 3-8 entries. These are the most important moments of inter-agent collaboration. Types:
  - "reaction_dialogue": An agent responded substantively to another's finding — quote or paraphrase the actual reaction text from the REACTION DIALOGUES section.
  - "blind_spot": One agent identified something others missed — use the CROSS-AGENT TAG ANALYSIS unique tags section.
  - "hidden_consensus": Agents independently arrived at similar conclusions — use CROSS-AGENT TAG ANALYSIS shared tags.
  - "stance_shift": An agent changed their confidence or approach after seeing another agent's work — look for reactions that led to follow-up findings.
- For each highlight, reference the specific finding, reaction, or tag that triggered it. Significance: "high" for moments that changed the analysis direction, "medium" for important corroboration, "low" for interesting but non-critical moments.
- blindSpots: 0-4 entries. Topics or angles that were under-investigated. Look at: unique tags only covered by one agent, skipped reactions (what agents chose not to engage with), missing categories that you'd expect for this research topic. "impact" must state the concrete decision risk. If no blind spots are evident, return an empty array.
- CRITICAL: All "agent" and "agents" values MUST be lowercase strings exactly matching one of: ${agentIdsStr}.
- Return ONLY valid JSON. No markdown, no explanation.`;
}

// ── LLM Summary Schema ───────────────────────────────────────────────────────

const llmSummarySchema = z.object({
	headline: z.string().min(1),
	overview: z.string().min(1),
	narrative: z
		.array(
			z.object({
				round: z.coerce.number().int().catch(1),
				agent: z.string(),
				action: z.string(),
				detail: z.string(),
				relatedAgents: z.array(z.string()).optional(),
			}),
		)
		.default([]),
	themes: z
		.array(
			z.object({
				name: z.string(),
				description: z.string(),
				agents: z.array(z.string()).default([]),
			}),
		)
		.default([]),
	theses: z
		.array(
			z.object({
				id: z.string().optional(),
				title: z.string(),
				confidence: z.coerce.number().min(0).max(1).catch(0.5),
				consensus: z.enum(['strong', 'mixed', 'contested']).catch('mixed'),
				oneLiner: z.string().default(''),
			}),
		)
		.default([]),
	recommendations: z
		.array(
			z.object({
				action: z.string(),
				priority: z.enum(['high', 'medium', 'low']).catch('medium'),
				reasoning: z.string().optional(),
			}),
		)
		.default([]),
	keyDebates: z
		.array(
			z.object({
				topic: z.string(),
				agents: z.array(z.string()).default([]),
				summary: z.string(),
				resolution: z.enum(['resolved', 'unresolved', 'partially_resolved']).catch('unresolved'),
			}),
		)
		.optional(),
	collaborationHighlights: z
		.array(
			z.object({
				type: z
					.enum(['reaction_dialogue', 'blind_spot', 'hidden_consensus', 'stance_shift'])
					.catch('reaction_dialogue'),
				agents: z.array(z.string()).default([]),
				summary: z.string(),
				round: z.coerce.number().int().catch(1),
				significance: z.enum(['high', 'medium', 'low']).catch('medium'),
			}),
		)
		.optional(),
	blindSpots: z
		.array(
			z.object({
				topic: z.string(),
				coveredBy: z.array(z.string()).default([]),
				missedBy: z.array(z.string()).default([]),
				impact: z.string(),
			}),
		)
		.optional(),
});

// ── JSON Repair ──────────────────────────────────────────────────────────────

/** Attempt to repair JSON truncated mid-output by closing unclosed strings and containers. */
export function repairTruncatedJson(text: string): string | null {
	if (!text || text.length < 10) return null;

	let repaired = text.trimEnd();

	// Single-pass scan tracking string state, consecutive backslashes, and container nesting
	const stack: Array<'{' | '['> = [];
	let inString = false;
	let consecutiveBackslashes = 0;

	for (const ch of repaired) {
		if (inString) {
			if (ch === '\\') {
				consecutiveBackslashes++;
			} else if (ch === '"') {
				if (consecutiveBackslashes % 2 === 0) {
					inString = false;
				}
				consecutiveBackslashes = 0;
			} else {
				consecutiveBackslashes = 0;
			}
		} else {
			if (ch === '"') {
				inString = true;
				consecutiveBackslashes = 0;
			} else if (ch === '{' || ch === '[') {
				stack.push(ch);
			} else if (ch === '}') {
				if (stack[stack.length - 1] === '{') stack.pop();
			} else if (ch === ']') {
				if (stack[stack.length - 1] === '[') stack.pop();
			}
		}
	}

	if (inString) {
		// Drop a trailing odd backslash so the closing quote is not escaped
		if (consecutiveBackslashes % 2 === 1) {
			repaired = repaired.slice(0, -1);
		}
		repaired += '"';
	} else {
		// Strip trailing comma, or complete a dangling colon with null
		repaired = repaired.replace(/,\s*$/, '');
		if (/:\s*$/.test(repaired)) {
			repaired += 'null';
		}
	}

	// Drop a dangling key inside an object whether truncated mid-key (`{"a": 1, "part`)
	// or right after the key's closing quote (`{"nested": {"key"`).
	if (stack[stack.length - 1] === '{') {
		repaired = repaired.replace(/,\s*"(?:\\.|[^"\\])*"$/, '');
		repaired = repaired.replace(/\{\s*"(?:\\.|[^"\\])*"$/, '{');
	}

	// Close remaining open containers in reverse nesting order
	while (stack.length > 0) {
		const open = stack.pop();
		repaired += open === '{' ? '}' : ']';
	}

	return repaired;
}

// ── Generator ────────────────────────────────────────────────────────────────

interface SummaryResilienceOptions {
	rateLimiter?: RateLimiter;
	circuitBreaker?: CircuitBreakerPort;
}

async function generateTaskSummary(
	model: string,
	researchPrompt: string,
	findings: Finding[],
	questions: Finding[],
	connections: Connection[],
	theses: InvestmentThesis[],
	activityLog: ActivityEntry[],
	allReactions: (Reaction & { finding: Finding })[],
	agentDefMap?: Map<string, AgentDefinition>,
	resilience?: SummaryResilienceOptions,
): Promise<StructuredSummary> {
	const analytics = computeSummaryAnalytics(findings, connections, theses, allReactions, agentDefMap);
	const prompt = buildSummaryPrompt(
		researchPrompt,
		findings,
		questions,
		connections,
		theses,
		activityLog,
		analytics,
		agentDefMap,
	);

	// Retry up to 3 times: LLM can return empty or truncated JSON
	let lastError: unknown;
	for (let attempt = 1; attempt <= 3; attempt++) {
		const text = await adkGenerate({
			model,
			systemInstruction:
				'You are an analytical summarizer. Produce concrete verdicts, not neutral descriptions. Return only valid JSON — no markdown, no explanation.',
			userMessage: prompt,
			maxOutputTokens: 24576,
			rateLimiter: resilience?.rateLimiter,
			circuitBreaker: resilience?.circuitBreaker,
		});

		const cleaned = extractJson(text);

		if (!cleaned || cleaned.length < 10) {
			lastError = new Error(`LLM returned empty/too-short response (attempt ${attempt}/3, length=${cleaned.length})`);
			if (attempt < 3) await new Promise((r) => setTimeout(r, 2000 * attempt));
			continue;
		}

		try {
			const rawParsed: unknown = JSON.parse(cleaned);
			return postProcessSummary(rawParsed, findings, connections, theses, allReactions, agentDefMap, analytics);
		} catch (err) {
			// Try to repair truncated JSON by closing open braces/brackets
			const repaired = repairTruncatedJson(cleaned);
			if (repaired) {
				try {
					const rawParsed: unknown = JSON.parse(repaired);
					return postProcessSummary(rawParsed, findings, connections, theses, allReactions, agentDefMap, analytics);
				} catch {
					// Repair didn't help — fall through to retry
				}
			}
			lastError = err;
			if (attempt < 3) await new Promise((r) => setTimeout(r, 2000 * attempt));
		}
	}

	throw lastError;
}

export function postProcessSummary(
	llmOutput: unknown,
	findings: Finding[],
	connections: Connection[],
	theses: InvestmentThesis[],
	allReactions: (Reaction & { finding: Finding })[],
	agentDefMap?: Map<string, AgentDefinition>,
	precomputed?: ComputedAnalytics,
): StructuredSummary {
	// Validate and apply safe defaults for optional/omitted LLM arrays
	const validated: LlmSummaryOutput = llmSummarySchema.parse(llmOutput);
	const analytics = precomputed ?? computeSummaryAnalytics(findings, connections, theses, allReactions, agentDefMap);
	const parsed: StructuredSummary = { ...validated, ...analytics };

	// Validate + enrich theses against actual database entries
	if (theses.length > 0) {
		const realThesisByTitle = new Map(theses.map((t) => [t.title.toLowerCase().trim(), t]));

		/** Fuzzy match: find the best matching real thesis if exact title match fails. */
		const fuzzyMatch = (summaryTitle: string): InvestmentThesis | undefined => {
			const lower = summaryTitle.toLowerCase().trim();
			if (!lower) return undefined;
			// Exact match first
			if (realThesisByTitle.has(lower)) return realThesisByTitle.get(lower);
			// Substring containment — LLM may truncate or prefix titles
			for (const [realTitle, realThesis] of realThesisByTitle) {
				if (realTitle && (realTitle.includes(lower) || lower.includes(realTitle))) return realThesis;
			}
			// Word overlap — at least 60% of words match
			const summaryWords = new Set(lower.split(/\s+/).filter((w) => w.length > 2));
			if (summaryWords.size === 0) return undefined;
			let bestOverlap = 0;
			let bestThesis: InvestmentThesis | undefined;
			for (const [realTitle, realThesis] of realThesisByTitle) {
				const realWords = new Set(realTitle.split(/\s+/).filter((w) => w.length > 2));
				const overlap = [...summaryWords].filter((w) => realWords.has(w)).length;
				const ratio = overlap / Math.max(summaryWords.size, realWords.size);
				if (ratio > bestOverlap && ratio >= 0.6) {
					bestOverlap = ratio;
					bestThesis = realThesis;
				}
			}
			return bestThesis;
		};

		// Match each LLM-generated thesis to a real one (fuzzy), deduplicating matched IDs
		const matchedIds = new Set<string>();
		const enriched: typeof parsed.theses = [];
		for (const t of parsed.theses) {
			const realThesis = fuzzyMatch(t.title);
			if (!realThesis || matchedIds.has(realThesis.id)) continue;
			matchedIds.add(realThesis.id);
			enriched.push({ ...t, id: realThesis.id, consensus: computeThesisConsensus(realThesis.votes) });
		}
		// Append any real theses the LLM omitted (ensure 100% coverage)
		for (const realThesis of theses) {
			if (matchedIds.has(realThesis.id)) continue;
			enriched.push({
				title: realThesis.title,
				confidence: realThesis.confidence,
				consensus: computeThesisConsensus(realThesis.votes),
				oneLiner: realThesis.thesis.slice(0, 200),
				id: realThesis.id,
			});
		}
		parsed.theses = enriched;
	} else {
		parsed.theses = [];
	}

	// Normalize agent IDs to lowercase and validate against actual findings.
	const validAgents = new Set(findings.map((f) => f.agent_id));
	const normalizeAgent = (id: string): string => {
		const lower = id.toLowerCase();
		return validAgents.has(lower) ? lower : id;
	};

	if (parsed.narrative) {
		for (const e of parsed.narrative) {
			e.agent = normalizeAgent(e.agent) as AgentId;
			if (e.relatedAgents) {
				e.relatedAgents = e.relatedAgents.map((a) => normalizeAgent(a) as AgentId).filter((a) => validAgents.has(a));
			}
		}
		parsed.narrative = parsed.narrative.filter((e) => validAgents.has(e.agent));
	}
	if (parsed.themes) {
		for (const t of parsed.themes) {
			t.agents = t.agents.map((a) => normalizeAgent(a) as AgentId).filter((a) => validAgents.has(a));
		}
	}
	if (parsed.keyDebates) {
		for (const d of parsed.keyDebates) {
			d.agents = d.agents.map((a) => normalizeAgent(a) as AgentId).filter((a) => validAgents.has(a));
		}
		// Remove debates with no valid agents
		parsed.keyDebates = parsed.keyDebates.filter((d) => d.agents.length >= 2);
	}
	if (parsed.collaborationHighlights) {
		for (const h of parsed.collaborationHighlights) {
			h.agents = h.agents.map((a) => normalizeAgent(a) as AgentId).filter((a) => validAgents.has(a));
		}
		parsed.collaborationHighlights = parsed.collaborationHighlights.filter((h) => h.agents.length >= 1);
	}
	if (parsed.blindSpots) {
		for (const b of parsed.blindSpots) {
			b.coveredBy = b.coveredBy.map((a) => normalizeAgent(a) as AgentId).filter((a) => validAgents.has(a));
			b.missedBy = b.missedBy.map((a) => normalizeAgent(a) as AgentId).filter((a) => validAgents.has(a));
		}
	}

	return parsed;
}

// ── Persistence & Orchestration ─────────────────────────────────────────────

/** Track in-progress generation to avoid duplicate concurrent runs. */
const summaryInProgress = new Set<string>();

export function isSummaryInProgress(taskId: string): boolean {
	return summaryInProgress.has(taskId);
}

/**
 * Full summary lifecycle: check cache → fetch data → generate via LLM → persist.
 * Returns null if already in progress, task not found, or generation fails.
 */
export async function generateAndSaveSummary(
	db: KnowledgeGraphDB,
	model: string,
	prompt: string,
	logger: Logger,
	taskId: string,
	agentDefMap?: Map<string, AgentDefinition>,
	resilience?: { rateLimiter?: RateLimiter; circuitBreaker?: CircuitBreakerPort },
): Promise<StructuredSummary | null> {
	if (summaryInProgress.has(taskId)) return null;
	// Mark synchronously before any await to prevent concurrent duplicate runs.
	summaryInProgress.add(taskId);

	try {
		// Check if already persisted
		const existing = await db.getSavedSummary(taskId);
		if (existing) return existing;

		const [rawFindings, rawQuestions, connections, theses, activityLog, allReactions] = await Promise.all([
			db.queryFindings({ limit: 500 }),
			db.queryFindings({ category: 'question', limit: 100 }),
			db.getConnections(),
			db.getTheses(),
			db.getRecentActivity(1000),
			db.getAllReactions(),
		]);
		const allFindings = rawFindings ?? [];
		const findings = allFindings.filter((f) => f.category !== 'question');
		const questions = [
			...allFindings.filter((f) => f.category === 'question'),
			...(rawQuestions ?? []).filter((f) => f.category === 'question'),
		];

		const summary = await generateTaskSummary(
			model,
			prompt,
			findings,
			questions,
			connections,
			theses,
			activityLog,
			allReactions,
			agentDefMap,
			resilience,
		);
		await db.saveSummary(taskId, summary);
		return summary;
	} catch (err) {
		logger.error('Summary generation failed', err, { taskId });
		return null;
	} finally {
		summaryInProgress.delete(taskId);
	}
}
