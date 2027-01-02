import { useCallback, useMemo } from "react";
import { buildAgentMap } from "../../lib/agents";
import type { Theme } from "../../lib/theme";
import type { AgentMeta, Connection, ConnectionRelationship, Finding, InvestmentThesis } from "../../lib/types";
import { computeSearchMatchIds, filterGraphData, type RoundFilterMode } from "./graphFilters";
import { getGraphAgentColor } from "./graphTheme";

export interface UseGraphDataOptions {
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	agentMeta: AgentMeta[];
	hiddenAgents: Set<string>;
	connectedOnly: boolean;
	selectedRound: number | null;
	roundMode?: RoundFilterMode;
	activeRelationships: Set<ConnectionRelationship>;
	searchQuery: string;
	theme?: Theme;
}

export function useGraphData({
	findings,
	connections,
	theses,
	agentMeta,
	hiddenAgents,
	connectedOnly,
	selectedRound,
	roundMode = "exact",
	activeRelationships,
	searchQuery,
	theme = "dark",
}: UseGraphDataOptions) {
	const agentMap = useMemo(() => buildAgentMap(agentMeta), [agentMeta]);
	const agentColorFn = useCallback(
		(agentId: string) => getGraphAgentColor(agentId, agentMap, theme),
		[agentMap, theme],
	);

	const structural = useMemo(
		() =>
			filterGraphData({
				findings,
				connections,
				theses,
				agentMeta,
				agentMap,
				hiddenAgents,
				connectedOnly,
				selectedRound,
				roundMode,
				activeRelationships,
				searchQuery: "",
			}),
		[
			findings,
			connections,
			theses,
			agentMeta,
			agentMap,
			hiddenAgents,
			connectedOnly,
			selectedRound,
			roundMode,
			activeRelationships,
		],
	);

	const searchMatchIds = useMemo(
		() =>
			computeSearchMatchIds(
				structural.visibleFindings,
				structural.visibleTheses,
				structural.findingIndexMap,
				structural.thesisIndexMap,
				agentMap,
				searchQuery,
			),
		[
			structural.visibleFindings,
			structural.visibleTheses,
			structural.findingIndexMap,
			structural.thesisIndexMap,
			agentMap,
			searchQuery,
		],
	);

	const fingerprintStr = useMemo(() => {
		const fKey = structural.visibleFindings
			.map((f) => `${f.id}:${f.confidence}:${structural.findingIndexMap.get(f.id) ?? ""}`)
			.join(",");
		const cKey = structural.visibleConnections.map((c) => `${c.id}:${c.relationship}:${c.strength}`).join(",");
		const tKey = structural.visibleTheses
			.map(
				(t) =>
					`${t.id}:${t.confidence}:${t.evidence.length}:${t.votes?.length ?? 0}:${structural.thesisIndexMap.get(t.id) ?? ""}`,
			)
			.join(",");
		return `${fKey}|${cKey}|${tKey}|${roundMode}`;
	}, [
		structural.visibleFindings,
		structural.visibleConnections,
		structural.visibleTheses,
		structural.findingIndexMap,
		structural.thesisIndexMap,
		roundMode,
	]);

	return {
		agentMap,
		activeAgents: structural.activeAgents,
		availableRounds: structural.availableRounds,
		agentColorFn,
		findingIndexMap: structural.findingIndexMap,
		thesisIndexMap: structural.thesisIndexMap,
		neighbors: structural.neighbors,
		visibleFindings: structural.visibleFindings,
		visibleConnections: structural.visibleConnections,
		visibleTheses: structural.visibleTheses,
		searchMatchIds,
		fingerprintStr,
		thesisEvidenceSets: structural.thesisEvidenceSets,
		hiddenCount: structural.hiddenCount,
		connectionStats: structural.connectionStats,
	};
}
