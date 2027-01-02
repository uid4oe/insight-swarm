import {
	CHALLENGE_RULE_MIN_RATIO,
	CONTRADICTION_MAX_RATIO,
	CONTRADICTION_MIN_RATIO,
} from "../../../shared/constants.js";
import type { AgentId, Finding, InvestmentThesis, StructuredSummary, TaskState } from "./types";

export { CHALLENGE_RULE_MIN_RATIO, CONTRADICTION_MAX_RATIO, CONTRADICTION_MIN_RATIO };

export type ContradictionBand = "deficit" | "balanced" | "high";
export type ChallengeStatus = "strong_dissent" | "meets_rule" | "below_rule" | "no_votes";
export type VoteMatrixCell = "support" | "challenge" | "author" | "evidence" | null;

export interface RoundMaturityPoint {
	round: number;
	findings: number;
	cumulativeFindings: number;
	connections: number;
	crossAgentConnections: number;
	contradictions: number;
	theses: number;
}

export interface AgentMatrixRow {
	agentId: AgentId;
	findings: number;
	connections: number;
	crossAgentConnections: number;
	crossAgentShare: number;
	thesesAuthored: number;
	votesSupport: number;
	votesChallenge: number;
	avgConfidence: number;
}

export interface ThesisVoteMatrixRow {
	thesisId: string;
	label: string;
	title: string;
	confidence: number;
	emergenceScore: number;
	createdBy: AgentId;
	authoredBy: AgentId;
	evidenceAgents: AgentId[];
	supportCount: number;
	challengeCount: number;
	cells: Record<string, VoteMatrixCell>;
}

export interface ContestedThesisEntry {
	thesisId: string;
	label: string;
	title: string;
	challengeCount: number;
	supportCount: number;
	emergenceScore: number;
	confidence: number;
}

export interface RankedContradictionEndpoint {
	id: string;
	index: number | null;
	title: string;
	agent: AgentId;
}

export interface RankedContradiction {
	id: string;
	strength: number;
	round: number;
	createdBy: AgentId;
	reasoning: string;
	isCrossAgent: boolean;
	findingA: RankedContradictionEndpoint;
	findingB: RankedContradictionEndpoint;
}

export interface EmergenceAnalytics {
	crossAgentConnectionRate: number;
	crossAgentCount: number;
	totalConnections: number;
	contradictionRatio: number;
	contradictionCount: number;
	contradictionBand: ContradictionBand;
	challengeVoteRatio: number;
	challengeVotes: number;
	supportVotes: number;
	totalVotes: number;
	meetsChallengeRule: boolean;
	challengeStatus: ChallengeStatus;
	roundMaturity: RoundMaturityPoint[];
	agentMatrix: AgentMatrixRow[];
	thesisVoteMatrix: ThesisVoteMatrixRow[];
	mostContestedTheses: ContestedThesisEntry[];
	strongestContradictions: RankedContradiction[];
}

export const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PAREN_FINDING_UUID_RE = new RegExp(
	`\\(\\s*finding\\s+(?:\\\`(${UUID_PATTERN})\\\`|\\[(${UUID_PATTERN})\\]|(${UUID_PATTERN}))\\s*\\)`,
	"gi",
);
const BACKTICK_UUID_RE = new RegExp(`\\\`(${UUID_PATTERN})\\\``, "gi");
const BRACKET_UUID_RE = new RegExp(`\\[(${UUID_PATTERN})\\](?!\\()`, "gi");
const BARE_UUID_RE = new RegExp(`(?<![0-9a-fA-F_/-])(${UUID_PATTERN})(?![0-9a-fA-F_/-])`, "gi");

export function buildFindingIndexMap(findings: Finding[]): Map<string, number> {
	const map = new Map<string, number>();
	for (let i = 0; i < findings.length; i++) {
		map.set(findings[i].id, i + 1);
	}
	return map;
}

export function buildThesisIndexMap(theses: ReadonlyArray<Pick<InvestmentThesis, "id">>): Map<string, number> {
	const map = new Map<string, number>();
	for (let i = 0; i < theses.length; i++) {
		map.set(theses[i].id, i + 1);
	}
	return map;
}

function lookupFindingIndex(map: Map<string, number>, uuid: string): number | undefined {
	return map.get(uuid) ?? map.get(uuid.toLowerCase()) ?? map.get(uuid.toUpperCase());
}

export function resolveFindingUuidMentions(
	text: string,
	findings: Finding[],
	findingIndexMap?: Map<string, number>,
): string {
	if (!text || text.length < 36 || !text.includes("-")) return text;
	const indexMap = findingIndexMap ?? buildFindingIndexMap(findings);
	if (indexMap.size === 0) return text;

	const replaceUuid = (match: string, uuid: string | undefined): string => {
		if (!uuid) return match;
		const idx = lookupFindingIndex(indexMap, uuid);
		return idx !== undefined ? `#${idx}` : match;
	};

	return text
		.replace(PAREN_FINDING_UUID_RE, (match, g1?: string, g2?: string, g3?: string) =>
			replaceUuid(match, g1 ?? g2 ?? g3),
		)
		.replace(BACKTICK_UUID_RE, replaceUuid)
		.replace(BRACKET_UUID_RE, replaceUuid)
		.replace(BARE_UUID_RE, replaceUuid);
}

function classifyContradictionBand(ratio: number): ContradictionBand {
	if (ratio < CONTRADICTION_MIN_RATIO) return "deficit";
	if (ratio <= CONTRADICTION_MAX_RATIO) return "balanced";
	return "high";
}

function classifyChallengeStatus(ratio: number, totalVotes: number): ChallengeStatus {
	if (totalVotes === 0) return "no_votes";
	if (ratio >= 0.6) return "strong_dissent";
	if (ratio >= CHALLENGE_RULE_MIN_RATIO) return "meets_rule";
	return "below_rule";
}

function collectParticipatingAgents(state: TaskState | null, summary: StructuredSummary | null): AgentId[] {
	const ordered: AgentId[] = [];
	const seen = new Set<AgentId>();
	const add = (id: AgentId | undefined | null) => {
		if (!id || seen.has(id)) return;
		seen.add(id);
		ordered.push(id);
	};

	if (state) {
		for (const m of state.agentMeta ?? []) add(m.id);
		for (const id of state.selectedAgents ?? []) add(id);
		for (const a of state.agents ?? []) add(a.agent_id);
		for (const f of state.findings ?? []) add(f.agent_id);
		for (const c of state.connections ?? []) add(c.created_by);
		for (const t of state.theses ?? []) {
			add(t.created_by);
			for (const v of t.votes ?? []) add(v.agent_id);
		}
	}

	if (ordered.length === 0 && summary?.agentBreakdown) {
		for (const b of summary.agentBreakdown) add(b.agentId);
	}

	return ordered;
}

export function computeEmergenceAnalytics(
	state: TaskState | null,
	summary: StructuredSummary | null,
): EmergenceAnalytics {
	const findings = state?.findings ?? [];
	const connections = state?.connections ?? [];
	const theses = state?.theses ?? [];

	const findingById = new Map<string, Finding>();
	const findingIndexMap = new Map<string, number>();
	const roundBuckets = new Map<
		number,
		{ findings: number; connections: number; crossAgent: number; contradictions: number; theses: number }
	>();
	const agentBuckets = new Map<
		AgentId,
		{
			findings: number;
			confSum: number;
			connections: number;
			crossAgent: number;
			thesesAuthored: number;
			votesSupport: number;
			votesChallenge: number;
		}
	>();

	const getRoundBucket = (round: number) => {
		let bucket = roundBuckets.get(round);
		if (!bucket) {
			bucket = { findings: 0, connections: 0, crossAgent: 0, contradictions: 0, theses: 0 };
			roundBuckets.set(round, bucket);
		}
		return bucket;
	};

	const getAgentBucket = (agentId: AgentId) => {
		let bucket = agentBuckets.get(agentId);
		if (!bucket) {
			bucket = {
				findings: 0,
				confSum: 0,
				connections: 0,
				crossAgent: 0,
				thesesAuthored: 0,
				votesSupport: 0,
				votesChallenge: 0,
			};
			agentBuckets.set(agentId, bucket);
		}
		return bucket;
	};

	let maxRound = 0;
	for (let i = 0; i < findings.length; i++) {
		const f = findings[i];
		findingById.set(f.id, f);
		findingIndexMap.set(f.id, i + 1);
		if (f.round > maxRound) maxRound = f.round;
		getRoundBucket(f.round).findings++;
		const ab = getAgentBucket(f.agent_id);
		ab.findings++;
		ab.confSum += f.confidence;
	}

	let totalConnections = connections.length;
	let crossAgentCount = 0;
	let contradictionCount = 0;

	for (const c of connections) {
		const fromF = findingById.get(c.from_finding_id);
		const toF = findingById.get(c.to_finding_id);
		const isCrossAgent = Boolean(fromF && toF && fromF.agent_id !== toF.agent_id);
		const isContradiction = c.relationship === "contradicts";
		if (isCrossAgent) crossAgentCount++;
		if (isContradiction) contradictionCount++;
		if (c.round > maxRound) maxRound = c.round;

		const rb = getRoundBucket(c.round);
		rb.connections++;
		if (isCrossAgent) rb.crossAgent++;
		if (isContradiction) rb.contradictions++;

		const ab = getAgentBucket(c.created_by);
		ab.connections++;
		if (isCrossAgent) ab.crossAgent++;
	}

	if (!state && summary) {
		totalConnections = summary.stats.connections;
		crossAgentCount = Math.round(totalConnections * summary.stats.crossAgentConnectionRate);
		contradictionCount = summary.tensionMap.filter((t) => t.relationship === "contradicts").length;
	}

	const crossAgentConnectionRate = totalConnections > 0 ? crossAgentCount / totalConnections : 0;
	const contradictionRatio = totalConnections > 0 ? contradictionCount / totalConnections : 0;
	const contradictionBand = classifyContradictionBand(contradictionRatio);

	let supportVotes = 0;
	let challengeVotes = 0;
	for (const t of theses) {
		let maxEvRound = 0;
		for (const e of t.evidence) {
			const f = findingById.get(e.finding_id);
			if (f && f.round > maxEvRound) maxEvRound = f.round;
		}
		const thesisRound = maxEvRound > 0 ? maxEvRound : 1;
		if (thesisRound > maxRound) maxRound = thesisRound;
		getRoundBucket(thesisRound).theses++;

		getAgentBucket(t.created_by).thesesAuthored++;
		for (const v of t.votes) {
			if (v.vote === "support") {
				supportVotes++;
				getAgentBucket(v.agent_id).votesSupport++;
			} else if (v.vote === "challenge") {
				challengeVotes++;
				getAgentBucket(v.agent_id).votesChallenge++;
			}
		}
	}
	if (!state && summary && supportVotes + challengeVotes === 0) {
		for (const b of summary.agentBreakdown ?? []) {
			supportVotes += b.votesSupport;
			challengeVotes += b.votesChallenge;
		}
	}
	const totalVotes = supportVotes + challengeVotes;
	const fallbackChallengeRatio = !state && summary ? summary.disagreementScore.challengeVoteRatio : 0;
	const challengeVoteRatio = totalVotes > 0 ? challengeVotes / totalVotes : fallbackChallengeRatio;
	const effectiveVoteCount = totalVotes > 0 ? totalVotes : fallbackChallengeRatio > 0 ? 1 : 0;
	const meetsChallengeRule = effectiveVoteCount > 0 && challengeVoteRatio >= CHALLENGE_RULE_MIN_RATIO;
	const challengeStatus = classifyChallengeStatus(challengeVoteRatio, effectiveVoteCount);

	const roundMaturity: RoundMaturityPoint[] = [];
	if (maxRound > 0) {
		let cumulativeFindings = 0;
		for (let round = 1; round <= maxRound; round++) {
			const rb = roundBuckets.get(round);
			const roundFindings = rb?.findings ?? 0;
			cumulativeFindings += roundFindings;
			roundMaturity.push({
				round,
				findings: roundFindings,
				cumulativeFindings,
				connections: rb?.connections ?? 0,
				crossAgentConnections: rb?.crossAgent ?? 0,
				contradictions: rb?.contradictions ?? 0,
				theses: rb?.theses ?? 0,
			});
		}
	}

	const participatingAgents = collectParticipatingAgents(state, summary);
	const summaryBreakdownByAgent = !state && summary ? new Map(summary.agentBreakdown.map((b) => [b.agentId, b])) : null;

	const agentMatrix: AgentMatrixRow[] = participatingAgents.map((agentId) => {
		const breakdown = summaryBreakdownByAgent?.get(agentId);
		if (breakdown) {
			return {
				agentId,
				findings: breakdown.findingsCount,
				connections: breakdown.connectionsCount,
				crossAgentConnections: 0,
				crossAgentShare: 0,
				thesesAuthored: breakdown.thesesCreated,
				votesSupport: breakdown.votesSupport,
				votesChallenge: breakdown.votesChallenge,
				avgConfidence: breakdown.avgConfidence,
			};
		}

		const ab = agentBuckets.get(agentId);
		const agentFindings = ab?.findings ?? 0;
		const agentConnections = ab?.connections ?? 0;
		const agentCrossAgent = ab?.crossAgent ?? 0;

		return {
			agentId,
			findings: agentFindings,
			connections: agentConnections,
			crossAgentConnections: agentCrossAgent,
			crossAgentShare: agentConnections > 0 ? agentCrossAgent / agentConnections : 0,
			thesesAuthored: ab?.thesesAuthored ?? 0,
			votesSupport: ab?.votesSupport ?? 0,
			votesChallenge: ab?.votesChallenge ?? 0,
			avgConfidence: agentFindings > 0 ? (ab?.confSum ?? 0) / agentFindings : 0,
		};
	});

	const thesisVoteMatrix: ThesisVoteMatrixRow[] = theses.map((t, idx) => {
		const evidenceAgentSet = new Set<AgentId>();
		for (const e of t.evidence) {
			const f = findingById.get(e.finding_id);
			if (f) evidenceAgentSet.add(f.agent_id);
		}
		const evidenceAgents = participatingAgents.filter((a) => evidenceAgentSet.has(a));
		for (const a of evidenceAgentSet) {
			if (!evidenceAgents.includes(a)) evidenceAgents.push(a);
		}

		const voteByAgent = new Map<AgentId, "support" | "challenge">();
		let tSupport = 0;
		let tChallenge = 0;
		for (const v of t.votes) {
			voteByAgent.set(v.agent_id, v.vote);
			if (v.vote === "support") tSupport++;
			else if (v.vote === "challenge") tChallenge++;
		}

		const cells: Record<string, VoteMatrixCell> = {};
		for (const agentId of participatingAgents) {
			const voted = voteByAgent.get(agentId);
			if (voted) {
				cells[agentId] = voted;
			} else if (t.created_by === agentId) {
				cells[agentId] = "author";
			} else if (evidenceAgentSet.has(agentId)) {
				cells[agentId] = "evidence";
			} else {
				cells[agentId] = null;
			}
		}

		return {
			thesisId: t.id,
			label: `T${idx + 1}`,
			title: t.title,
			confidence: t.confidence,
			emergenceScore: evidenceAgents.length,
			createdBy: t.created_by,
			authoredBy: t.created_by,
			evidenceAgents,
			supportCount: tSupport,
			challengeCount: tChallenge,
			cells,
		};
	});

	const mostContestedTheses: ContestedThesisEntry[] = thesisVoteMatrix
		.map((row) => ({
			thesisId: row.thesisId,
			label: row.label,
			title: row.title,
			challengeCount: row.challengeCount,
			supportCount: row.supportCount,
			emergenceScore: row.emergenceScore,
			confidence: row.confidence,
		}))
		.sort(
			(a, b) =>
				b.challengeCount - a.challengeCount ||
				b.emergenceScore - a.emergenceScore ||
				b.confidence - a.confidence ||
				a.label.localeCompare(b.label),
		);

	const contradictingConnections = connections.filter((c) => c.relationship === "contradicts");
	let strongestContradictions: RankedContradiction[];

	if (contradictingConnections.length > 0) {
		strongestContradictions = contradictingConnections
			.map((c) => {
				const fromF = findingById.get(c.from_finding_id);
				const toF = findingById.get(c.to_finding_id);
				const agentA = fromF?.agent_id ?? c.created_by;
				const agentB = toF?.agent_id ?? c.created_by;
				return {
					id: c.id,
					strength: c.strength,
					round: c.round,
					createdBy: c.created_by,
					reasoning: resolveFindingUuidMentions(c.reasoning, findings, findingIndexMap),
					isCrossAgent: Boolean(fromF && toF && fromF.agent_id !== toF.agent_id),
					findingA: {
						id: c.from_finding_id,
						index: findingIndexMap.get(c.from_finding_id) ?? null,
						title: fromF?.title ?? c.from_finding_id,
						agent: agentA,
					},
					findingB: {
						id: c.to_finding_id,
						index: findingIndexMap.get(c.to_finding_id) ?? null,
						title: toF?.title ?? c.to_finding_id,
						agent: agentB,
					},
				};
			})
			.sort((a, b) => b.strength - a.strength || b.round - a.round || a.id.localeCompare(b.id));
	} else if (connections.length === 0 && summary?.tensionMap && summary.tensionMap.length > 0) {
		strongestContradictions = summary.tensionMap
			.map((t) => ({
				id: t.id,
				strength: t.strength ?? (t.relationship === "contradicts" ? 0.8 : 0.6),
				round: t.round ?? 0,
				createdBy: t.createdBy ?? t.findingA.agent,
				reasoning: resolveFindingUuidMentions(t.reasoning, findings, findingIndexMap),
				isCrossAgent: t.findingA.agent !== t.findingB.agent,
				findingA: {
					id: t.findingA.id,
					index: findingIndexMap.get(t.findingA.id) ?? null,
					title: t.findingA.title,
					agent: t.findingA.agent,
				},
				findingB: {
					id: t.findingB.id,
					index: findingIndexMap.get(t.findingB.id) ?? null,
					title: t.findingB.title,
					agent: t.findingB.agent,
				},
			}))
			.sort((a, b) => b.strength - a.strength || b.round - a.round || a.id.localeCompare(b.id));
	} else {
		strongestContradictions = [];
	}

	return {
		crossAgentConnectionRate,
		crossAgentCount,
		totalConnections,
		contradictionRatio,
		contradictionCount,
		contradictionBand,
		challengeVoteRatio,
		challengeVotes,
		supportVotes,
		totalVotes,
		meetsChallengeRule,
		challengeStatus,
		roundMaturity,
		agentMatrix,
		thesisVoteMatrix,
		mostContestedTheses,
		strongestContradictions,
	};
}
