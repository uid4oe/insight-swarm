// ── Agent Utilities ──────────────────────────────────────────────────────────
// Shared helpers used by the agent loop and agent tools.

import type { InvestmentThesis } from '../../domain/types.js';

/**
 * Returns theses that the given agent has not yet voted on
 * (excluding theses the agent created itself).
 */
export function getUnvotedTheses(agentId: string, theses: InvestmentThesis[]): InvestmentThesis[] {
	return theses.filter((t) => t.created_by !== agentId && !t.votes.some((v) => v.agent_id === agentId));
}

/** Compute cosine similarity between two embedding vectors. */
export function cosineSimilarity(a: number[], b: number[]): number {
	if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
	let dot = 0;
	let magA = 0;
	let magB = 0;
	for (let i = 0; i < a.length; i++) {
		dot += a[i] * b[i];
		magA += a[i] * a[i];
		magB += b[i] * b[i];
	}
	const denom = Math.sqrt(magA) * Math.sqrt(magB);
	return denom < 1e-10 ? 0 : dot / denom;
}

/** Normalize free-text category to a consistent snake_case form. */
export function normalizeCategory(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/&/g, 'and')
		.replace(/[^a-z0-9\s-]/g, '')
		.replace(/[-\s]+/g, '_')
		.replace(/^_|_$/g, '');
}
