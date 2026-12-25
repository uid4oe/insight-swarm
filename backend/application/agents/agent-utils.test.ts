import { describe, expect, it } from 'vitest';
import type { InvestmentThesis } from '../../domain/types.js';
import { cosineSimilarity, getUnvotedTheses, normalizeCategory } from './agent-utils.js';

const makeThesis = (overrides: Partial<InvestmentThesis> = {}): InvestmentThesis => ({
	id: 't-1',
	title: 'Test thesis',
	thesis: 'Test',
	evidence: [],
	connections_used: [],
	confidence: 0.8,
	market_size: null,
	timing: null,
	risks: [],
	votes: [],
	status: 'proposed',
	created_by: 'financial',
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

describe('getUnvotedTheses', () => {
	it('returns theses not created by or voted on by the agent', () => {
		const theses = [
			makeThesis({ id: 't-1', created_by: 'financial' }),
			makeThesis({ id: 't-2', created_by: 'operational' }),
			makeThesis({ id: 't-3', created_by: 'legal' }),
		];
		const result = getUnvotedTheses('market', theses);
		expect(result).toHaveLength(3);
	});

	it('excludes theses created by the agent', () => {
		const theses = [
			makeThesis({ id: 't-1', created_by: 'financial' }),
			makeThesis({ id: 't-2', created_by: 'financial' }),
		];
		const result = getUnvotedTheses('financial', theses);
		expect(result).toHaveLength(0);
	});

	it('excludes theses already voted on by the agent', () => {
		const theses = [
			makeThesis({
				id: 't-1',
				created_by: 'operational',
				votes: [{ agent_id: 'financial', vote: 'support', reasoning: 'Agree' }],
			}),
			makeThesis({ id: 't-2', created_by: 'legal' }),
		];
		const result = getUnvotedTheses('financial', theses);
		expect(result).toHaveLength(1);
		expect(result[0].id).toBe('t-2');
	});
});

describe('cosineSimilarity and normalizeCategory', () => {
	it('computes cosine similarity and normalizes categories cleanly', () => {
		expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
		expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
		expect(cosineSimilarity([], [])).toBe(0);
		expect(normalizeCategory('Legal & Compliance')).toBe('legal_and_compliance');
	});
});
