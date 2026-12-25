// ── Summary Analytics ────────────────────────────────────────────────────────
// Pure functions that compute structured deliverables from raw swarm data.
// No LLM calls — these are deterministic transformations of findings,
// connections, theses, and reactions into display-ready analytics.

import type { AgentDefinition } from '../../shared/agent-definitions.js';
import { AGENT_DEFINITION_MAP } from '../../shared/agent-definitions.js';
import { normalizeSafeHttpUrl } from '../../shared/url.js';
import type {
	AgentBreakdown,
	AgentEvolution,
	AgentId,
	ConfidenceDistribution,
	Connection,
	ConversationThread,
	EvidenceChain,
	Finding,
	InvestmentThesis,
	Reaction,
	ReactionDialogue,
	RiskEntry,
	StructuredSummary,
	TagOverlap,
	TensionEntry,
} from '../domain/types.js';

// ── Thesis Consensus ────────────────────────────────────────────────────────

/** Classify thesis consensus from actual agent votes. */
export function computeThesisConsensus(votes: InvestmentThesis['votes']): 'strong' | 'mixed' | 'contested' {
	if (votes.length === 0) return 'mixed';
	const supportCount = votes.filter((v) => v.vote === 'support').length;
	const supportRatio = supportCount / votes.length;
	return supportRatio >= 0.75 ? 'strong' : supportRatio <= 0.25 ? 'contested' : 'mixed';
}

// ── Evidence Chains ─────────────────────────────────────────────────────────

/** Build evidence chain for each thesis — how findings led to synthesis. */
export function buildEvidenceChains(
	findings: Finding[],
	connections: Connection[],
	theses: InvestmentThesis[],
): EvidenceChain[] {
	const findingMap = new Map(findings.map((f) => [f.id, f]));
	const connectionsByFinding = new Map<string, Connection[]>();
	for (const c of connections) {
		const arr = connectionsByFinding.get(c.from_finding_id) ?? [];
		arr.push(c);
		connectionsByFinding.set(c.from_finding_id, arr);
	}

	return theses.map((thesis) => {
		const consensus = computeThesisConsensus(thesis.votes);
		const evidenceIds = new Set(thesis.evidence.map((ev) => ev.finding_id));

		const chain = thesis.evidence.map((e) => {
			const finding = findingMap.get(e.finding_id);
			const outgoingConnections = connectionsByFinding.get(e.finding_id) ?? [];
			const relevantConn = outgoingConnections.find((c) => evidenceIds.has(c.to_finding_id));

			return {
				findingId: e.finding_id,
				findingTitle: finding?.title ?? 'Unknown',
				agent: (finding?.agent_id ?? 'unknown') as AgentId,
				role: e.relevance as 'primary' | 'supporting' | 'contextual',
				confidence: finding?.confidence ?? 0,
				...(relevantConn
					? {
							connectionTo: {
								targetFindingId: relevantConn.to_finding_id,
								relationship: relevantConn.relationship,
								strength: relevantConn.strength,
							},
						}
					: {}),
			};
		});

		const challengeVotes = thesis.votes
			.filter((v) => v.vote === 'challenge')
			.map((v) => ({
				agent: v.agent_id as AgentId,
				reasoning: v.reasoning,
			}));

		return {
			thesisId: thesis.id,
			thesisTitle: thesis.title,
			confidence: thesis.confidence,
			consensus,
			chain,
			challengeVotes,
		};
	});
}

// ── Tension Map ─────────────────────────────────────────────────────────────

/** Find tensions — contradicts or cross-agent disagreements. */
export function buildTensionMap(connections: Connection[], findings: Finding[]): TensionEntry[] {
	const findingMap = new Map(findings.map((f) => [f.id, f]));
	const tensions: TensionEntry[] = [];

	for (const c of connections) {
		if (c.relationship !== 'contradicts') continue;
		const fromFinding = findingMap.get(c.from_finding_id);
		const toFinding = findingMap.get(c.to_finding_id);
		if (!fromFinding || !toFinding) continue;
		if (fromFinding.agent_id === toFinding.agent_id) continue;

		tensions.push({
			id: c.id,
			findingA: {
				id: fromFinding.id,
				title: fromFinding.title,
				agent: fromFinding.agent_id as AgentId,
				confidence: fromFinding.confidence,
			},
			findingB: {
				id: toFinding.id,
				title: toFinding.title,
				agent: toFinding.agent_id as AgentId,
				confidence: toFinding.confidence,
			},
			relationship: 'contradicts',
			reasoning: c.reasoning,
			strength: c.strength,
			round: c.round,
			createdBy: c.created_by,
		});
	}

	return tensions.sort((a, b) => {
		const strengthDiff = (b.strength ?? 0) - (a.strength ?? 0);
		if (strengthDiff !== 0) return strengthDiff;
		const roundDiff = (b.round ?? 0) - (a.round ?? 0);
		if (roundDiff !== 0) return roundDiff;
		return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
	});
}

// ── Risk Matrix ─────────────────────────────────────────────────────────────

/** Build risk matrix from challenge votes, low-confidence findings, and unresolved tensions. */
export function buildRiskMatrix(
	findings: Finding[],
	theses: InvestmentThesis[],
	tensions: TensionEntry[],
): RiskEntry[] {
	const risks: RiskEntry[] = [];

	for (const thesis of theses) {
		const challenges = thesis.votes.filter((v) => v.vote === 'challenge');
		if (challenges.length === 0) continue;
		const totalVotes = thesis.votes.length;
		const challengeRatio = challenges.length / totalVotes;
		const severity = challengeRatio > 0.5 ? 'high' : challengeRatio > 0.25 ? 'medium' : 'low';

		risks.push({
			title: `Contested: ${thesis.title}`,
			severity,
			source: 'challenge_vote',
			description: challenges.map((v) => `${v.agent_id}: ${v.reasoning}`).join('; '),
			relatedThesisId: thesis.id,
			relatedFindingIds: thesis.evidence.map((e) => e.finding_id),
		});
	}

	for (const t of tensions) {
		if (t.resolution) continue;
		risks.push({
			title: `Tension: ${t.findingA.title} vs ${t.findingB.title}`,
			severity: 'medium',
			source: 'unresolved_tension',
			description: t.reasoning,
			relatedFindingIds: [t.findingA.id, t.findingB.id],
		});
	}

	const primaryEvidenceIds = new Set<string>();
	for (const thesis of theses) {
		for (const e of thesis.evidence) {
			if (e.relevance === 'primary') primaryEvidenceIds.add(e.finding_id);
		}
	}
	for (const f of findings) {
		if (primaryEvidenceIds.has(f.id) && f.confidence < 0.5) {
			risks.push({
				title: `Weak primary evidence: ${f.title}`,
				severity: f.confidence < 0.3 ? 'high' : 'medium',
				source: 'low_confidence',
				description: `Finding used as primary evidence has only ${Math.round(f.confidence * 100)}% confidence`,
				relatedFindingIds: [f.id],
			});
		}
	}

	return risks.sort((a, b) => {
		const order = { high: 0, medium: 1, low: 2 };
		return order[a.severity] - order[b.severity];
	});
}

// ── Confidence Distribution ─────────────────────────────────────────────────

/** Compute confidence distribution and agreement metrics. */
export function buildConfidenceDistribution(findings: Finding[], theses: InvestmentThesis[]): ConfidenceDistribution {
	const high = findings.filter((f) => f.confidence >= 0.7).length;
	const medium = findings.filter((f) => f.confidence >= 0.4 && f.confidence < 0.7).length;
	const low = findings.filter((f) => f.confidence < 0.4).length;
	const averageConfidence =
		findings.length > 0 ? findings.reduce((sum, f) => sum + f.confidence, 0) / findings.length : 0;

	let agreementSum = 0;
	let votedCount = 0;
	for (const thesis of theses) {
		if (thesis.votes.length === 0) continue;
		const supportRatio = thesis.votes.filter((v) => v.vote === 'support').length / thesis.votes.length;
		agreementSum += supportRatio;
		votedCount++;
	}
	const agentAgreement = votedCount > 0 ? agreementSum / votedCount : 0;

	return { high, medium, low, averageConfidence, agentAgreement };
}

// ── Disagreement Score ──────────────────────────────────────────────────────

/** Compute disagreement metrics for a task. */
export function buildDisagreementScore(
	theses: InvestmentThesis[],
	tensions: TensionEntry[],
): StructuredSummary['disagreementScore'] {
	const totalVotes = theses.reduce((sum, t) => sum + t.votes.length, 0);
	const challengeVotes = theses.reduce((sum, t) => sum + t.votes.filter((v) => v.vote === 'challenge').length, 0);
	const challengeVoteRatio = totalVotes > 0 ? challengeVotes / totalVotes : 0;
	const unresolvedTensions = tensions.filter((t) => !t.resolution).length;

	return { challengeVoteRatio, tensionCount: tensions.length, unresolvedTensions };
}

// ── Agent Breakdown ─────────────────────────────────────────────────────────

/** Per-agent contribution breakdown. */
export function buildAgentBreakdown(
	findings: Finding[],
	connections: Connection[],
	theses: InvestmentThesis[],
	agentDefMap?: Map<string, AgentDefinition>,
): AgentBreakdown[] {
	const effectiveDefMap = agentDefMap ?? AGENT_DEFINITION_MAP;
	const byAgent = new Map<
		AgentId,
		{
			findingsCount: number;
			confSum: number;
			categories: Set<string>;
			connectionsCount: number;
			thesesCreated: number;
			votesSupport: number;
			votesChallenge: number;
		}
	>();

	const getAcc = (agentId: AgentId) => {
		let acc = byAgent.get(agentId);
		if (!acc) {
			acc = {
				findingsCount: 0,
				confSum: 0,
				categories: new Set<string>(),
				connectionsCount: 0,
				thesesCreated: 0,
				votesSupport: 0,
				votesChallenge: 0,
			};
			byAgent.set(agentId, acc);
		}
		return acc;
	};

	for (const f of findings) {
		if (!f.agent_id) continue;
		const acc = getAcc(f.agent_id);
		acc.findingsCount++;
		acc.confSum += f.confidence;
		acc.categories.add(f.category);
	}
	for (const c of connections) {
		if (!c.created_by) continue;
		getAcc(c.created_by).connectionsCount++;
	}
	for (const t of theses) {
		if (t.created_by) {
			getAcc(t.created_by).thesesCreated++;
		}
		for (const v of t.votes) {
			if (!v.agent_id) continue;
			const acc = getAcc(v.agent_id);
			if (v.vote === 'support') acc.votesSupport++;
			else acc.votesChallenge++;
		}
	}

	const breakdown: AgentBreakdown[] = [];
	for (const [agentId, acc] of byAgent) {
		const def = effectiveDefMap.get(agentId);
		breakdown.push({
			agentId,
			role: def ? def.label.toLowerCase() : 'unknown',
			findingsCount: acc.findingsCount,
			connectionsCount: acc.connectionsCount,
			thesesCreated: acc.thesesCreated,
			votesSupport: acc.votesSupport,
			votesChallenge: acc.votesChallenge,
			avgConfidence: acc.findingsCount > 0 ? acc.confSum / acc.findingsCount : 0,
			categories: [...acc.categories],
		});
	}
	return breakdown;
}

// ── Sources ─────────────────────────────────────────────────────────────────

/** Deduplicate and aggregate references/sources from findings. */
export function buildSources(findings: Finding[]): Array<{ url: string; title: string; citedBy: AgentId[] }> {
	const urlMap = new Map<string, { title: string; citedBy: Set<string> }>();
	for (const f of findings) {
		for (const ref of f.references) {
			if (!ref.url) continue;
			const normalizedUrl = normalizeSafeHttpUrl(ref.url);
			if (!normalizedUrl) continue;
			const existing = urlMap.get(normalizedUrl);
			if (existing) {
				existing.citedBy.add(f.agent_id);
			} else {
				urlMap.set(normalizedUrl, { title: ref.title, citedBy: new Set([f.agent_id]) });
			}
		}
	}
	return [...urlMap.entries()].map(([url, { title, citedBy }]) => ({
		url,
		title,
		citedBy: [...citedBy],
	}));
}

// ── Reaction Dialogues ──────────────────────────────────────────────────────

/** Build reaction dialogues — shows how agents responded to each other's findings. */
export function buildReactionDialogues(
	allReactions: (Reaction & { finding: Finding })[],
	findings: Finding[],
): ReactionDialogue[] {
	const byFinding = new Map<string, (Reaction & { finding: Finding })[]>();
	for (const r of allReactions) {
		if (r.status === 'pending') continue;
		const arr = byFinding.get(r.finding_id) || [];
		arr.push(r);
		byFinding.set(r.finding_id, arr);
	}

	const childByParent = new Map<string, Finding>();
	for (const f of findings) {
		if (f.parent_finding_id) childByParent.set(`${f.parent_finding_id}:${f.agent_id}`, f);
	}

	const dialogues: ReactionDialogue[] = [];
	for (const [findingId, reactions] of byFinding) {
		const finding = reactions[0]?.finding;
		if (!finding) continue;

		dialogues.push({
			findingId,
			findingTitle: finding.title,
			findingAgent: finding.agent_id,
			round: finding.round,
			reactions: reactions.map((r) => {
				const followUp = childByParent.get(`${findingId}:${r.agent_id}`);
				return {
					agentId: r.agent_id,
					text: r.reaction ?? '',
					status: r.status as 'reacted' | 'skipped',
					...(followUp ? { followUpFindingId: followUp.id } : {}),
				};
			}),
		});
	}

	return dialogues.sort((a, b) => a.round - b.round);
}

// ── Conversation Threads ────────────────────────────────────────────────────

/** Build conversation threads from parent_finding_id chains. */
export function buildConversationThreads(findings: Finding[]): ConversationThread[] {
	const findingMap = new Map(findings.map((f) => [f.id, f]));
	const childrenOf = new Map<string, Finding[]>();
	for (const f of findings) {
		if (!f.parent_finding_id) continue;
		const arr = childrenOf.get(f.parent_finding_id) || [];
		arr.push(f);
		childrenOf.set(f.parent_finding_id, arr);
	}

	// Start only from true roots (have replies, and have no parent in this dataset).
	const trueRoots = findings.filter(
		(f) => childrenOf.has(f.id) && (!f.parent_finding_id || !findingMap.has(f.parent_finding_id)),
	);

	const threads: ConversationThread[] = [];
	for (const root of trueRoots) {
		const replies: ConversationThread['replies'] = [];
		const agents = new Set<string>([root.agent_id]);
		const visited = new Set<string>([root.id]);
		const queue: Array<{ id: string; depth: number }> = [{ id: root.id, depth: 0 }];

		while (queue.length > 0) {
			const item = queue.shift();
			if (!item) break;
			const children = childrenOf.get(item.id) || [];
			for (const child of children) {
				if (visited.has(child.id)) continue;
				visited.add(child.id);
				agents.add(child.agent_id);
				replies.push({
					findingId: child.id,
					title: child.title,
					agent: child.agent_id,
					round: child.round,
					confidence: child.confidence,
					depth: item.depth + 1,
				});
				queue.push({ id: child.id, depth: item.depth + 1 });
			}
		}

		if (agents.size >= 2 && replies.length > 0) {
			threads.push({
				rootFindingId: root.id,
				rootTitle: root.title,
				rootAgent: root.agent_id,
				round: root.round,
				replies,
				agentCount: agents.size,
			});
		}
	}

	return threads.sort((a, b) => a.round - b.round);
}

// ── Tag Overlap ─────────────────────────────────────────────────────────────

/** Build cross-agent tag analysis — shared tags (consensus) and unique tags (blind spots). */
export function buildTagOverlap(findings: Finding[]): TagOverlap {
	const tagAgents = new Map<string, Map<string, number>>();
	for (const f of findings) {
		if (f.category === 'question' || f.confidence === 0) continue;
		for (const tag of f.tags) {
			const agentMap = tagAgents.get(tag) || new Map<string, number>();
			agentMap.set(f.agent_id, (agentMap.get(f.agent_id) || 0) + 1);
			tagAgents.set(tag, agentMap);
		}
	}

	const sharedTags: TagOverlap['sharedTags'] = [];
	const blindSpotTags: TagOverlap['blindSpotTags'] = [];

	for (const [tag, agentMap] of tagAgents) {
		const agents = [...agentMap.keys()];
		const totalCount = [...agentMap.values()].reduce((a, b) => a + b, 0);

		if (agents.length >= 2) {
			sharedTags.push({ tag, agents, findingCount: totalCount });
		} else if (agents.length === 1 && totalCount >= 2) {
			blindSpotTags.push({ tag, agent: agents[0], findingCount: totalCount });
		}
	}

	sharedTags.sort((a, b) => b.agents.length - a.agents.length || b.findingCount - a.findingCount);
	blindSpotTags.sort((a, b) => b.findingCount - a.findingCount);

	return { sharedTags: sharedTags.slice(0, 20), blindSpotTags: blindSpotTags.slice(0, 10) };
}

// ── Stance Evolution ────────────────────────────────────────────────────────

/** Build per-agent evolution — how each agent's analysis evolved across rounds. */
export function buildAgentEvolution(
	findings: Finding[],
	allReactions: (Reaction & { finding: Finding })[],
): AgentEvolution[] {
	const byAgentRounds = new Map<AgentId, Map<number, { confSum: number; count: number; categories: Set<string> }>>();
	let maxRound = 0;

	for (const f of findings) {
		if (f.round > maxRound) maxRound = f.round;
		let agentRounds = byAgentRounds.get(f.agent_id);
		if (!agentRounds) {
			agentRounds = new Map();
			byAgentRounds.set(f.agent_id, agentRounds);
		}
		if (f.confidence <= 0) continue;
		let bucket = agentRounds.get(f.round);
		if (!bucket) {
			bucket = { confSum: 0, count: 0, categories: new Set<string>() };
			agentRounds.set(f.round, bucket);
		}
		bucket.confSum += f.confidence;
		bucket.count++;
		bucket.categories.add(f.category);
	}

	const reactionsGiven = new Map<string, number>();
	const reactionsReceived = new Map<string, number>();
	for (const r of allReactions) {
		if (r.status !== 'reacted') continue;
		const givenKey = `${r.agent_id}:${r.finding.round}`;
		reactionsGiven.set(givenKey, (reactionsGiven.get(givenKey) || 0) + 1);
		const receivedKey = `${r.finding.agent_id}:${r.finding.round}`;
		reactionsReceived.set(receivedKey, (reactionsReceived.get(receivedKey) || 0) + 1);
	}

	const evolution: AgentEvolution[] = [];
	for (const [agentId, agentRounds] of byAgentRounds) {
		const rounds: AgentEvolution['rounds'] = [];

		for (let round = 1; round <= maxRound; round++) {
			const bucket = agentRounds.get(round);
			if (!bucket || bucket.count === 0) continue;

			rounds.push({
				round,
				avgConfidence: bucket.confSum / bucket.count,
				findingCount: bucket.count,
				topCategories: [...bucket.categories].slice(0, 3),
				reactionsGiven: reactionsGiven.get(`${agentId}:${round}`) ?? 0,
				reactionsReceived: reactionsReceived.get(`${agentId}:${round}`) ?? 0,
			});
		}

		let confidenceTrend: AgentEvolution['confidenceTrend'] = 'stable';
		if (rounds.length >= 2) {
			const first = rounds[0].avgConfidence;
			const last = rounds[rounds.length - 1].avgConfidence;
			const delta = last - first;
			if (delta > 0.1) confidenceTrend = 'increasing';
			else if (delta < -0.1) confidenceTrend = 'decreasing';
		}

		const firstCats = new Set(rounds[0]?.topCategories ?? []);
		const lastCats = new Set(rounds[rounds.length - 1]?.topCategories ?? []);
		const categoryShift = rounds.length >= 2 && [...lastCats].filter((c) => !firstCats.has(c)).length > 0;

		evolution.push({ agentId, rounds, confidenceTrend, categoryShift });
	}
	return evolution;
}
