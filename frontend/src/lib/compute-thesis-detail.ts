// ── Pure Client-Side Thesis Backtracking ─────────────────────────────────────
// Matches backend GET /api/tasks/:id/theses/:thesisId identically with zero fetches.

import type { Connection, Finding, InvestmentThesis, ThesisDetail } from "./types";

const MAX_REACTION_DEPTH = 20;

export interface ThesisGraphState {
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
}

export function computeThesisDetail(state: ThesisGraphState, thesisId: string): ThesisDetail | null {
	const thesis = state.theses.find((t) => t.id === thesisId);
	if (!thesis) return null;

	const findingById = new Map<string, Finding>();
	for (const f of state.findings) {
		findingById.set(f.id, f);
	}

	// Preserve evidence order while deduplicating IDs
	const evidenceFindings: Finding[] = [];
	const seenEvidenceIds = new Set<string>();
	for (const item of thesis.evidence) {
		if (seenEvidenceIds.has(item.finding_id)) continue;
		const finding = findingById.get(item.finding_id);
		if (finding) {
			seenEvidenceIds.add(item.finding_id);
			evidenceFindings.push(finding);
		}
	}

	// Connections explicitly cited by the thesis
	const usedIdSet = new Set(thesis.connections_used);
	const connectionsUsed = state.connections.filter((c) => usedIdSet.has(c.id));

	// Walk parent_finding_id chains for each evidence finding (depth 1..20, cycle-safe)
	const reactionChains: Record<string, Finding[]> = {};
	for (const finding of evidenceFindings) {
		const chain: Finding[] = [];
		const visited = new Set<string>([finding.id]);
		let parentId = finding.parent_finding_id;
		let depth = 0;

		while (parentId && depth < MAX_REACTION_DEPTH && !visited.has(parentId)) {
			visited.add(parentId);
			const parent = findingById.get(parentId);
			if (!parent) break;
			chain.push(parent);
			parentId = parent.parent_finding_id;
			depth++;
		}

		if (chain.length > 0) {
			reactionChains[finding.id] = chain;
		}
	}

	// All connections touching any evidence finding
	const allRelevantConnections = state.connections.filter(
		(c) => seenEvidenceIds.has(c.from_finding_id) || seenEvidenceIds.has(c.to_finding_id),
	);

	// Emergence score: number of distinct agents contributing evidence
	const emergence_score = new Set(evidenceFindings.map((f) => f.agent_id)).size;

	return {
		thesis,
		evidenceFindings,
		connectionsUsed,
		reactionChains,
		allRelevantConnections,
		emergence_score,
	};
}
