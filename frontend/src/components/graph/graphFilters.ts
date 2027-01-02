import { type AgentMap, buildAgentMap, getAgentLabel, getAgentShortLabel } from "../../lib/agents";
import { buildFindingIndexMap } from "../../lib/emergence-analytics";
import type { AgentMeta, Connection, ConnectionRelationship, Finding, InvestmentThesis } from "../../lib/types";

export type RoundFilterMode = "exact" | "cumulative";

export interface ConnectionStats {
	supports: number;
	contradicts: number;
	enables: number;
	amplifies: number;
	crossAgent: number;
	total: number;
}

export interface FilterGraphParams {
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	agentMeta: AgentMeta[];
	agentMap?: AgentMap;
	hiddenAgents: Set<string>;
	connectedOnly: boolean;
	selectedRound: number | null;
	roundMode?: RoundFilterMode;
	activeRelationships: Set<ConnectionRelationship>;
	searchQuery: string;
}

export interface FilteredGraphData {
	activeAgents: string[];
	availableRounds: number[];
	effectiveRound: number | null;
	findingIndexMap: Map<string, number>;
	thesisIndexMap: Map<string, number>;
	visibleFindings: Finding[];
	visibleConnections: Connection[];
	visibleTheses: InvestmentThesis[];
	neighbors: Map<string, Set<string>>;
	thesisEvidenceSets: Map<string, Set<string>>;
	searchMatchIds: Set<string> | null;
	hiddenCount: number;
	connectionStats: ConnectionStats;
}

export function resolveEffectiveRound(
	selectedRound: number | null,
	availableRounds: ReadonlyArray<number>,
): number | null {
	if (selectedRound === null) return null;
	return availableRounds.includes(selectedRound) ? selectedRound : null;
}

export function computeSearchMatchIds(
	visibleFindings: ReadonlyArray<Finding>,
	visibleTheses: ReadonlyArray<InvestmentThesis>,
	findingIndexMap: ReadonlyMap<string, number>,
	thesisIndexMap: ReadonlyMap<string, number>,
	agentMap: AgentMap,
	searchQuery: string,
): Set<string> | null {
	const trimmedQuery = searchQuery.trim().toLowerCase();
	if (!trimmedQuery) return null;

	const searchMatchIds = new Set<string>();
	for (const f of visibleFindings) {
		const idx = findingIndexMap.get(f.id);
		const fullLabel = getAgentLabel(f.agent_id, agentMap).toLowerCase();
		const shortLabel = getAgentShortLabel(f.agent_id, agentMap).toLowerCase();
		if (
			f.title.toLowerCase().includes(trimmedQuery) ||
			f.category.toLowerCase().includes(trimmedQuery) ||
			f.agent_id.toLowerCase().includes(trimmedQuery) ||
			fullLabel.includes(trimmedQuery) ||
			shortLabel.includes(trimmedQuery) ||
			f.tags.some((t) => t.toLowerCase().includes(trimmedQuery)) ||
			(idx !== undefined && `#${idx}` === trimmedQuery)
		) {
			searchMatchIds.add(f.id);
		}
	}
	for (let i = 0; i < visibleTheses.length; i++) {
		const t = visibleTheses[i];
		const tLabel = `t${thesisIndexMap.get(t.id) ?? i + 1}`;
		if (t.title.toLowerCase().includes(trimmedQuery) || tLabel === trimmedQuery) {
			searchMatchIds.add(`thesis:${t.id}`);
		}
	}
	return searchMatchIds;
}

export function filterGraphData({
	findings,
	connections,
	theses,
	agentMeta,
	agentMap,
	hiddenAgents,
	connectedOnly,
	selectedRound,
	roundMode = "exact",
	activeRelationships,
	searchQuery,
}: FilterGraphParams): FilteredGraphData {
	const resolvedAgentMap = agentMap ?? buildAgentMap(agentMeta);
	const findingIndexMap = buildFindingIndexMap(findings);
	const thesisIndexMap = new Map<string, number>();
	for (let i = 0; i < theses.length; i++) {
		thesisIndexMap.set(theses[i].id, i + 1);
	}

	// Derive active agents and rounds from unfiltered findings so filter pills stay stable
	const allFindingAgents = new Set(findings.map((f) => f.agent_id));
	const orderedFromMeta = agentMeta.map((m) => m.id).filter((id) => allFindingAgents.has(id));
	const remainingAgents = [...allFindingAgents].filter((id) => !orderedFromMeta.includes(id));
	const activeAgents = [...orderedFromMeta, ...remainingAgents];

	const roundSet = new Set<number>();
	for (const f of findings) roundSet.add(f.round);
	const availableRounds = [...roundSet].sort((a, b) => a - b);
	const effectiveRound = resolveEffectiveRound(selectedRound, availableRounds);

	const baseFindings = findings.filter((f) => {
		if (hiddenAgents.has(f.agent_id)) return false;
		if (effectiveRound !== null) {
			if (roundMode === "cumulative") {
				if (f.round > effectiveRound) return false;
			} else if (f.round !== effectiveRound) {
				return false;
			}
		}
		return true;
	});

	const baseFindingIds = new Set(baseFindings.map((f) => f.id));
	const baseConnections = connections.filter(
		(c) => baseFindingIds.has(c.from_finding_id) && baseFindingIds.has(c.to_finding_id),
	);

	// Compute relationship legend stats before relationship filter so every count remains informative
	const connectionStats: ConnectionStats = {
		supports: 0,
		contradicts: 0,
		enables: 0,
		amplifies: 0,
		crossAgent: 0,
		total: 0,
	};
	const baseFindingAgentMap = new Map<string, string>();
	for (const f of baseFindings) baseFindingAgentMap.set(f.id, f.agent_id);

	for (const c of baseConnections) {
		connectionStats.total++;
		if (c.relationship === "supports") connectionStats.supports++;
		else if (c.relationship === "contradicts") connectionStats.contradicts++;
		else if (c.relationship === "enables") connectionStats.enables++;
		else if (c.relationship === "amplifies") connectionStats.amplifies++;
		const fromAgent = baseFindingAgentMap.get(c.from_finding_id);
		const toAgent = baseFindingAgentMap.get(c.to_finding_id);
		if (fromAgent && toAgent && fromAgent !== toAgent) connectionStats.crossAgent++;
	}

	const visibleConnections =
		activeRelationships.size === 0
			? baseConnections
			: baseConnections.filter((c) => activeRelationships.has(c.relationship));

	// Drop orphan theses with zero visible evidence findings whenever agent or round filters are active
	const hasNodeFilter = effectiveRound !== null || hiddenAgents.size > 0;
	const visibleTheses = hasNodeFilter
		? theses.filter((t) => t.evidence.some((e) => baseFindingIds.has(e.finding_id)))
		: theses;

	const neighbors = new Map<string, Set<string>>();
	const connectedNodeIds = new Set<string>();

	const link = (a: string, b: string) => {
		let setA = neighbors.get(a);
		if (!setA) {
			setA = new Set<string>();
			neighbors.set(a, setA);
		}
		setA.add(b);

		let setB = neighbors.get(b);
		if (!setB) {
			setB = new Set<string>();
			neighbors.set(b, setB);
		}
		setB.add(a);
	};

	for (const c of visibleConnections) {
		connectedNodeIds.add(c.from_finding_id);
		connectedNodeIds.add(c.to_finding_id);
		link(c.from_finding_id, c.to_finding_id);
	}

	for (const thesis of visibleTheses) {
		const thesisNodeId = `thesis:${thesis.id}`;
		if (!neighbors.has(thesisNodeId)) neighbors.set(thesisNodeId, new Set());
		for (const e of thesis.evidence) {
			if (!baseFindingIds.has(e.finding_id)) continue;
			connectedNodeIds.add(e.finding_id);
			link(thesisNodeId, e.finding_id);
		}
	}

	const visibleFindings = connectedOnly ? baseFindings.filter((f) => connectedNodeIds.has(f.id)) : baseFindings;
	const visibleFindingIds = new Set(visibleFindings.map((f) => f.id));
	const hiddenCount = connectedOnly ? baseFindings.length - visibleFindings.length : 0;

	const thesisEvidenceSets = new Map<string, Set<string>>();
	for (const thesis of visibleTheses) {
		const visibleEvidence = new Set<string>();
		for (const e of thesis.evidence) {
			if (visibleFindingIds.has(e.finding_id)) visibleEvidence.add(e.finding_id);
		}
		thesisEvidenceSets.set(`thesis:${thesis.id}`, visibleEvidence);
	}

	const searchMatchIds = computeSearchMatchIds(
		visibleFindings,
		visibleTheses,
		findingIndexMap,
		thesisIndexMap,
		resolvedAgentMap,
		searchQuery,
	);

	return {
		activeAgents,
		availableRounds,
		effectiveRound,
		findingIndexMap,
		thesisIndexMap,
		visibleFindings,
		visibleConnections,
		visibleTheses,
		neighbors,
		thesisEvidenceSets,
		searchMatchIds,
		hiddenCount,
		connectionStats,
	};
}
