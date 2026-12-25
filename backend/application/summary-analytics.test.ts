import { describe, expect, it } from 'vitest';
import type { Connection, Finding, InvestmentThesis, Reaction, TensionEntry } from '../domain/types.js';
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

// ── Factories ────────────────────────────────────────────────────────────

const makeFinding = (overrides: Partial<Finding> = {}): Finding => ({
	id: 'f-1',
	agent_id: 'financial',
	round: 1,
	category: 'revenue',
	title: 'Strong revenue growth',
	description: 'Revenue grew 40% YoY',
	confidence: 0.85,
	tags: ['revenue', 'growth'],
	references: [],
	parent_finding_id: null,
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

const makeConnection = (overrides: Partial<Connection> = {}): Connection => ({
	id: 'c-1',
	from_finding_id: 'f-1',
	to_finding_id: 'f-2',
	relationship: 'supports',
	strength: 0.8,
	reasoning: 'Related findings',
	created_by: 'financial',
	round: 1,
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

const makeThesis = (overrides: Partial<InvestmentThesis> = {}): InvestmentThesis => ({
	id: 't-1',
	title: 'Strong investment thesis',
	thesis: 'The company is well positioned',
	evidence: [{ finding_id: 'f-1', reasoning: 'Revenue data', relevance: 'primary' }],
	connections_used: ['c-1'],
	confidence: 0.8,
	market_size: '$100B',
	timing: '12 months',
	risks: ['Competition'],
	votes: [{ agent_id: 'operational', vote: 'support', reasoning: 'Agree' }],
	status: 'proposed',
	created_by: 'financial',
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

// ── Tests ────────────────────────────────────────────────────────────────

describe('computeThesisConsensus', () => {
	it('classifies strong (>=75%), contested (<=25%), mixed, and empty votes', () => {
		expect(computeThesisConsensus([])).toBe('mixed');
		expect(
			computeThesisConsensus([
				{ agent_id: 'a', vote: 'support', reasoning: '' },
				{ agent_id: 'b', vote: 'support', reasoning: '' },
				{ agent_id: 'c', vote: 'support', reasoning: '' },
				{ agent_id: 'd', vote: 'challenge', reasoning: '' },
			]),
		).toBe('strong');
		expect(
			computeThesisConsensus([
				{ agent_id: 'a', vote: 'support', reasoning: '' },
				{ agent_id: 'b', vote: 'challenge', reasoning: '' },
			]),
		).toBe('mixed');
		expect(
			computeThesisConsensus([
				{ agent_id: 'a', vote: 'support', reasoning: '' },
				{ agent_id: 'b', vote: 'challenge', reasoning: '' },
				{ agent_id: 'c', vote: 'challenge', reasoning: '' },
				{ agent_id: 'd', vote: 'challenge', reasoning: '' },
			]),
		).toBe('contested');
	});
});

describe('buildEvidenceChains', () => {
	it('builds a chain for each thesis', () => {
		const findings = [makeFinding({ id: 'f-1' }), makeFinding({ id: 'f-2', agent_id: 'operational' })];
		const connections = [makeConnection()];
		const theses = [makeThesis()];

		const chains = buildEvidenceChains(findings, connections, theses);
		expect(chains).toHaveLength(1);
		expect(chains[0].thesisId).toBe('t-1');
		expect(chains[0].chain).toHaveLength(1);
	});

	it('determines consensus based on vote ratio', () => {
		const findings = [makeFinding()];
		const strong = makeThesis({
			votes: [
				{ agent_id: 'a', vote: 'support', reasoning: '' },
				{ agent_id: 'b', vote: 'support', reasoning: '' },
				{ agent_id: 'c', vote: 'support', reasoning: '' },
				{ agent_id: 'd', vote: 'support', reasoning: '' },
			],
		});
		const contested = makeThesis({
			id: 't-2',
			votes: [
				{ agent_id: 'a', vote: 'challenge', reasoning: '' },
				{ agent_id: 'b', vote: 'challenge', reasoning: '' },
				{ agent_id: 'c', vote: 'challenge', reasoning: '' },
				{ agent_id: 'd', vote: 'challenge', reasoning: '' },
			],
		});

		const chains = buildEvidenceChains(findings, [], [strong, contested]);
		expect(chains[0].consensus).toBe('strong');
		expect(chains[1].consensus).toBe('contested');
	});

	it('collects challenge votes', () => {
		const findings = [makeFinding()];
		const thesis = makeThesis({
			votes: [{ agent_id: 'legal', vote: 'challenge', reasoning: 'Regulatory risk' }],
		});
		const chains = buildEvidenceChains(findings, [], [thesis]);
		expect(chains[0].challengeVotes).toHaveLength(1);
		expect(chains[0].challengeVotes[0].reasoning).toBe('Regulatory risk');
	});
});

describe('buildTensionMap', () => {
	it('finds cross-agent contradictions', () => {
		const findings = [makeFinding({ id: 'f-1', agent_id: 'financial' }), makeFinding({ id: 'f-2', agent_id: 'legal' })];
		const connections = [
			makeConnection({
				from_finding_id: 'f-1',
				to_finding_id: 'f-2',
				relationship: 'contradicts',
			}),
		];
		const tensions = buildTensionMap(connections, findings);
		expect(tensions).toHaveLength(1);
		expect(tensions[0].findingA.agent).toBe('financial');
		expect(tensions[0].findingB.agent).toBe('legal');
	});

	it('ignores same-agent contradictions', () => {
		const findings = [
			makeFinding({ id: 'f-1', agent_id: 'financial' }),
			makeFinding({ id: 'f-2', agent_id: 'financial' }),
		];
		const connections = [
			makeConnection({
				from_finding_id: 'f-1',
				to_finding_id: 'f-2',
				relationship: 'contradicts',
			}),
		];
		expect(buildTensionMap(connections, findings)).toHaveLength(0);
	});

	it('ignores non-contradicts relationships', () => {
		const findings = [makeFinding({ id: 'f-1', agent_id: 'financial' }), makeFinding({ id: 'f-2', agent_id: 'legal' })];
		const connections = [makeConnection({ from_finding_id: 'f-1', to_finding_id: 'f-2', relationship: 'supports' })];
		expect(buildTensionMap(connections, findings)).toHaveLength(0);
	});

	it('populates strength, round, and createdBy metadata', () => {
		const findings = [makeFinding({ id: 'f-1', agent_id: 'financial' }), makeFinding({ id: 'f-2', agent_id: 'legal' })];
		const connections = [
			makeConnection({
				id: 'c-meta',
				from_finding_id: 'f-1',
				to_finding_id: 'f-2',
				relationship: 'contradicts',
				strength: 0.92,
				round: 3,
				created_by: 'market',
				reasoning: 'Growth forecast conflicts with regulatory cap',
			}),
		];

		const tensions = buildTensionMap(connections, findings);
		expect(tensions).toHaveLength(1);
		expect(tensions[0]).toMatchObject({
			id: 'c-meta',
			strength: 0.92,
			round: 3,
			createdBy: 'market',
			relationship: 'contradicts',
			reasoning: 'Growth forecast conflicts with regulatory cap',
		});
	});

	it('sorts tensions deterministically by strength desc, round desc, then id asc', () => {
		const findings = [
			makeFinding({ id: 'f-1', agent_id: 'financial' }),
			makeFinding({ id: 'f-2', agent_id: 'legal' }),
			makeFinding({ id: 'f-3', agent_id: 'market' }),
		];
		const connections = [
			makeConnection({
				id: 'c-b',
				from_finding_id: 'f-1',
				to_finding_id: 'f-2',
				relationship: 'contradicts',
				strength: 0.8,
				round: 2,
			}),
			makeConnection({
				id: 'c-a',
				from_finding_id: 'f-1',
				to_finding_id: 'f-2',
				relationship: 'contradicts',
				strength: 0.8,
				round: 2,
			}),
			makeConnection({
				id: 'c-newer',
				from_finding_id: 'f-1',
				to_finding_id: 'f-3',
				relationship: 'contradicts',
				strength: 0.8,
				round: 3,
			}),
			makeConnection({
				id: 'c-strongest',
				from_finding_id: 'f-2',
				to_finding_id: 'f-3',
				relationship: 'contradicts',
				strength: 0.95,
				round: 1,
			}),
			makeConnection({
				id: 'c-weakest',
				from_finding_id: 'f-2',
				to_finding_id: 'f-3',
				relationship: 'contradicts',
				strength: 0.4,
				round: 4,
			}),
		];

		const tensions = buildTensionMap(connections, findings);
		expect(tensions.map((t) => t.id)).toEqual(['c-strongest', 'c-newer', 'c-a', 'c-b', 'c-weakest']);
	});

	it('skips contradictions referencing missing findings', () => {
		const findings = [makeFinding({ id: 'f-1', agent_id: 'financial' })];
		const connections = [
			makeConnection({
				id: 'c-missing',
				from_finding_id: 'f-1',
				to_finding_id: 'f-missing',
				relationship: 'contradicts',
			}),
		];
		expect(buildTensionMap(connections, findings)).toEqual([]);
	});
});

describe('buildRiskMatrix', () => {
	it('creates risk from challenge votes', () => {
		const thesis = makeThesis({
			votes: [
				{ agent_id: 'a', vote: 'challenge', reasoning: 'Weak evidence' },
				{ agent_id: 'b', vote: 'support', reasoning: 'OK' },
			],
		});
		const risks = buildRiskMatrix([], [thesis], []);
		expect(risks.some((r) => r.source === 'challenge_vote')).toBe(true);
	});

	it('creates risk from unresolved tensions', () => {
		const tension: TensionEntry = {
			id: 'ten-1',
			findingA: { id: 'f-1', title: 'A', agent: 'financial', confidence: 0.8 },
			findingB: { id: 'f-2', title: 'B', agent: 'legal', confidence: 0.7 },
			relationship: 'contradicts',
			reasoning: 'Disagree',
		};
		const risks = buildRiskMatrix([], [], [tension]);
		expect(risks.some((r) => r.source === 'unresolved_tension')).toBe(true);
	});

	it('creates risk from low-confidence primary evidence', () => {
		const finding = makeFinding({ id: 'f-weak', confidence: 0.3 });
		const thesis = makeThesis({
			evidence: [{ finding_id: 'f-weak', reasoning: 'Key data', relevance: 'primary' }],
			votes: [],
		});
		const risks = buildRiskMatrix([finding], [thesis], []);
		expect(risks.some((r) => r.source === 'low_confidence')).toBe(true);
	});

	it('sorts by severity (high first)', () => {
		const finding = makeFinding({ id: 'f-weak', confidence: 0.2 });
		const thesis = makeThesis({
			evidence: [{ finding_id: 'f-weak', reasoning: 'Key', relevance: 'primary' }],
			votes: [{ agent_id: 'a', vote: 'challenge', reasoning: 'Bad' }],
		});
		const tension: TensionEntry = {
			id: 'ten-1',
			findingA: { id: 'f-1', title: 'A', agent: 'financial', confidence: 0.8 },
			findingB: { id: 'f-2', title: 'B', agent: 'legal', confidence: 0.7 },
			relationship: 'contradicts',
			reasoning: 'Disagree',
		};
		const risks = buildRiskMatrix([finding], [thesis], [tension]);
		expect(risks.length).toBeGreaterThan(0);
		// Verify sorted: severity decreases or stays same
		const severityOrder = { high: 0, medium: 1, low: 2 };
		for (let i = 1; i < risks.length; i++) {
			expect(severityOrder[risks[i].severity]).toBeGreaterThanOrEqual(severityOrder[risks[i - 1].severity]);
		}
	});
});

describe('buildConfidenceDistribution', () => {
	it('buckets findings by confidence', () => {
		const findings = [
			makeFinding({ confidence: 0.9 }),
			makeFinding({ id: 'f-2', confidence: 0.5 }),
			makeFinding({ id: 'f-3', confidence: 0.2 }),
		];
		const dist = buildConfidenceDistribution(findings, []);
		expect(dist.high).toBe(1);
		expect(dist.medium).toBe(1);
		expect(dist.low).toBe(1);
	});

	it('computes average confidence', () => {
		const findings = [makeFinding({ confidence: 0.6 }), makeFinding({ id: 'f-2', confidence: 0.8 })];
		const dist = buildConfidenceDistribution(findings, []);
		expect(dist.averageConfidence).toBeCloseTo(0.7);
	});

	it('computes agent agreement from thesis votes', () => {
		const theses = [
			makeThesis({
				votes: [
					{ agent_id: 'a', vote: 'support', reasoning: '' },
					{ agent_id: 'b', vote: 'support', reasoning: '' },
				],
			}),
		];
		const dist = buildConfidenceDistribution([], theses);
		expect(dist.agentAgreement).toBe(1); // 100% support
	});

	it('returns 0 agreement when no theses have votes', () => {
		const dist = buildConfidenceDistribution([], [makeThesis({ votes: [] })]);
		expect(dist.agentAgreement).toBe(0);
	});
});

describe('buildDisagreementScore', () => {
	it('computes challenge vote ratio', () => {
		const theses = [
			makeThesis({
				votes: [
					{ agent_id: 'a', vote: 'challenge', reasoning: '' },
					{ agent_id: 'b', vote: 'support', reasoning: '' },
				],
			}),
		];
		const score = buildDisagreementScore(theses, []);
		expect(score.challengeVoteRatio).toBeCloseTo(0.5);
	});

	it('counts tensions', () => {
		const tensions: TensionEntry[] = [
			{
				id: 't-1',
				findingA: { id: 'f-1', title: 'A', agent: 'a', confidence: 0.8 },
				findingB: { id: 'f-2', title: 'B', agent: 'b', confidence: 0.7 },
				relationship: 'contradicts',
				reasoning: 'Disagree',
			},
			{
				id: 't-2',
				findingA: { id: 'f-3', title: 'C', agent: 'a', confidence: 0.6 },
				findingB: { id: 'f-4', title: 'D', agent: 'c', confidence: 0.5 },
				relationship: 'contradicts',
				reasoning: 'Also disagree',
				resolution: 'Resolved',
			},
		];
		const score = buildDisagreementScore([], tensions);
		expect(score.tensionCount).toBe(2);
		expect(score.unresolvedTensions).toBe(1);
	});
});

describe('buildAgentBreakdown', () => {
	it('breaks down contributions per agent', () => {
		const findings = [
			makeFinding({ id: 'f-1', agent_id: 'financial' }),
			makeFinding({ id: 'f-2', agent_id: 'financial' }),
			makeFinding({ id: 'f-3', agent_id: 'operational' }),
		];
		const connections = [makeConnection({ created_by: 'financial' })];
		const theses = [makeThesis({ created_by: 'financial' })];

		const agentDef = new Map([
			[
				'financial',
				{
					id: 'financial',
					label: 'FINANCIAL',
					shortLabel: 'Financial',
					color: '#c084fc',
					description: '',
					perspective: '',
				},
			],
			[
				'operational',
				{
					id: 'operational',
					label: 'OPERATIONAL',
					shortLabel: 'Operational',
					color: '#22d3ee',
					description: '',
					perspective: '',
				},
			],
		]);

		const breakdown = buildAgentBreakdown(findings, connections, theses, agentDef);
		expect(breakdown).toHaveLength(2);

		const financial = breakdown.find((b) => b.agentId === 'financial');
		expect(financial).toBeDefined();
		expect(financial?.findingsCount).toBe(2);
		expect(financial?.connectionsCount).toBe(1);
		expect(financial?.thesesCreated).toBe(1);
		expect(financial?.role).toBe('financial');
	});

	it('includes connection-only, vote-only, thesis-author-only, and custom agents with safe avgConfidence', () => {
		const findings = [makeFinding({ id: 'f-1', agent_id: 'financial', confidence: 0.9 })];
		const connections = [makeConnection({ id: 'c-1', created_by: 'connector_bot' })];
		const theses = [
			makeThesis({
				id: 't-1',
				created_by: 'synthesizer_custom',
				votes: [
					{ agent_id: 'voter_only', vote: 'support', reasoning: 'Solid' },
					{ agent_id: 'voter_only', vote: 'challenge', reasoning: 'Needs sensitivity analysis' },
				],
			}),
		];

		const customDefs = new Map([
			[
				'synthesizer_custom',
				{
					id: 'synthesizer_custom',
					label: 'CUSTOM SYNTH',
					shortLabel: 'Synth',
					color: '#f59e0b',
					description: '',
					perspective: '',
				},
			],
		]);

		const breakdown = buildAgentBreakdown(findings, connections, theses, customDefs);
		expect(breakdown.map((b) => b.agentId)).toEqual(['financial', 'connector_bot', 'synthesizer_custom', 'voter_only']);

		expect(breakdown.find((b) => b.agentId === 'connector_bot')).toEqual({
			agentId: 'connector_bot',
			role: 'unknown',
			findingsCount: 0,
			connectionsCount: 1,
			thesesCreated: 0,
			votesSupport: 0,
			votesChallenge: 0,
			avgConfidence: 0,
			categories: [],
		});

		expect(breakdown.find((b) => b.agentId === 'synthesizer_custom')).toEqual({
			agentId: 'synthesizer_custom',
			role: 'custom synth',
			findingsCount: 0,
			connectionsCount: 0,
			thesesCreated: 1,
			votesSupport: 0,
			votesChallenge: 0,
			avgConfidence: 0,
			categories: [],
		});

		expect(breakdown.find((b) => b.agentId === 'voter_only')).toEqual({
			agentId: 'voter_only',
			role: 'unknown',
			findingsCount: 0,
			connectionsCount: 0,
			thesesCreated: 0,
			votesSupport: 1,
			votesChallenge: 1,
			avgConfidence: 0,
			categories: [],
		});
	});
});

describe('buildSources', () => {
	it('deduplicates and aggregates references', () => {
		const findings = [
			makeFinding({
				id: 'f-1',
				agent_id: 'financial',
				references: [{ url: 'https://example.com', title: 'Source 1' }],
			}),
			makeFinding({
				id: 'f-2',
				agent_id: 'operational',
				references: [{ url: 'https://example.com', title: 'Source 1' }],
			}),
			makeFinding({
				id: 'f-3',
				agent_id: 'legal',
				references: [{ url: 'https://other.example.com', title: 'Source 2' }],
			}),
		];
		const sources = buildSources(findings);
		expect(sources).toHaveLength(2);
		const deduped = sources.find((s) => s.url === 'https://example.com');
		expect(deduped).toBeDefined();
		expect(deduped?.citedBy).toContain('financial');
		expect(deduped?.citedBy).toContain('operational');
	});

	it('skips references without URLs', () => {
		const findings = [makeFinding({ references: [{ title: 'No URL' }] })];
		expect(buildSources(findings)).toHaveLength(0);
	});

	it('filters out unsafe or non-http(s) URLs and trims valid URLs before deduplication', () => {
		const findings = [
			makeFinding({
				id: 'f-1',
				agent_id: 'financial',
				references: [
					{ url: '  https://example.com/filing  ', title: 'SEC Filing' },
					{ url: 'javascript:alert(1)', title: 'JS Injection' },
					{ url: 'data:text/html,<script>alert(1)</script>', title: 'Data URI' },
					{ url: 'file:///etc/passwd', title: 'Local File' },
					{ url: 'https://example.com/\nnewline', title: 'Control Char' },
				],
			}),
			makeFinding({
				id: 'f-2',
				agent_id: 'legal',
				references: [
					{ url: 'https://example.com/filing', title: 'SEC Filing Duplicate' },
					{ url: 'vbscript:msgbox(1)', title: 'VBScript' },
					{ url: '   ', title: 'Blank' },
				],
			}),
		];

		const sources = buildSources(findings);
		expect(sources).toEqual([
			{
				url: 'https://example.com/filing',
				title: 'SEC Filing',
				citedBy: ['financial', 'legal'],
			},
		]);
	});
});

describe('buildConversationThreads', () => {
	it('builds threads from parent-child chains', () => {
		const findings = [
			makeFinding({ id: 'root', agent_id: 'financial' }),
			makeFinding({ id: 'reply-1', agent_id: 'operational', parent_finding_id: 'root', round: 2 }),
			makeFinding({ id: 'reply-2', agent_id: 'legal', parent_finding_id: 'root', round: 2 }),
		];
		const threads = buildConversationThreads(findings);
		expect(threads).toHaveLength(1);
		expect(threads[0].rootFindingId).toBe('root');
		expect(threads[0].replies).toHaveLength(2);
		expect(threads[0].agentCount).toBe(3);
	});

	it('requires at least 2 agents for a thread', () => {
		const findings = [
			makeFinding({ id: 'root', agent_id: 'financial' }),
			makeFinding({ id: 'reply', agent_id: 'financial', parent_finding_id: 'root' }),
		];
		expect(buildConversationThreads(findings)).toHaveLength(0);
	});

	it('produces a single thread rooted at true root for multi-level chains', () => {
		const findings = [
			makeFinding({ id: 'root', agent_id: 'financial', round: 1 }),
			makeFinding({ id: 'level1', agent_id: 'operational', parent_finding_id: 'root', round: 2 }),
			makeFinding({ id: 'level2', agent_id: 'legal', parent_finding_id: 'level1', round: 3 }),
		];
		const threads = buildConversationThreads(findings);
		expect(threads).toHaveLength(1);
		expect(threads[0].rootFindingId).toBe('root');
		expect(threads[0].replies).toHaveLength(2);
		expect(threads[0].replies[0]).toMatchObject({ findingId: 'level1', depth: 1 });
		expect(threads[0].replies[1]).toMatchObject({ findingId: 'level2', depth: 2 });
		expect(threads[0].agentCount).toBe(3);
	});

	it('terminates safely when parent_finding_id graph contains a cycle', () => {
		const findings = [
			makeFinding({ id: 'root', agent_id: 'financial', round: 1 }),
			makeFinding({ id: 'a', agent_id: 'operational', parent_finding_id: 'root', round: 2 }),
			makeFinding({ id: 'b', agent_id: 'legal', parent_finding_id: 'a', round: 3 }),
			// Orphaned cycle with no root
			makeFinding({ id: 'cyc1', agent_id: 'market', parent_finding_id: 'cyc2', round: 1 }),
			makeFinding({ id: 'cyc2', agent_id: 'management', parent_finding_id: 'cyc1', round: 1 }),
		];
		const threads = buildConversationThreads(findings);
		expect(threads).toHaveLength(1);
		expect(threads[0].rootFindingId).toBe('root');
		expect(threads[0].replies.map((r) => r.findingId)).toEqual(['a', 'b']);
	});
});

describe('buildReactionDialogues', () => {
	const makeReaction = (overrides: Partial<Reaction> & { finding: Finding }): Reaction & { finding: Finding } => ({
		id: 'r-1',
		finding_id: overrides.finding.id,
		agent_id: 'operational',
		status: 'reacted',
		reaction: 'Good point, scaling risk remains.',
		created_at: '2026-01-01T00:00:00Z',
		reacted_at: '2026-01-01T00:01:00Z',
		...overrides,
	});

	it('groups reacted and skipped reactions, excludes pending, and links follow-up findings', () => {
		const f1 = makeFinding({ id: 'f-1', agent_id: 'financial', round: 1 });
		const f2 = makeFinding({ id: 'f-2', agent_id: 'market', round: 2 });
		const followup = makeFinding({ id: 'f-fu', agent_id: 'operational', parent_finding_id: 'f-1', round: 2 });

		const reactions = [
			makeReaction({ id: 'r-2', finding: f2, agent_id: 'legal', status: 'skipped', reaction: 'Out of scope' }),
			makeReaction({ id: 'r-1', finding: f1, agent_id: 'operational', status: 'reacted', reaction: 'Confirmed' }),
			makeReaction({ id: 'r-3', finding: f1, agent_id: 'legal', status: 'pending', reaction: null }),
		];

		const dialogues = buildReactionDialogues(reactions, [f1, f2, followup]);
		expect(dialogues).toHaveLength(2);
		expect(dialogues[0].round).toBe(1);
		expect(dialogues[0].reactions).toHaveLength(1);
		expect(dialogues[0].reactions[0]).toMatchObject({
			agentId: 'operational',
			status: 'reacted',
			followUpFindingId: 'f-fu',
		});
		expect(dialogues[1].round).toBe(2);
		expect(dialogues[1].reactions[0]).toMatchObject({
			agentId: 'legal',
			status: 'skipped',
			text: 'Out of scope',
		});
	});
});

describe('buildAgentEvolution', () => {
	it('tracks per-round confidence trend, category shift, and reaction counts', () => {
		const f1 = makeFinding({ id: 'f-1', agent_id: 'financial', round: 1, category: 'revenue', confidence: 0.5 });
		const f2 = makeFinding({ id: 'f-2', agent_id: 'financial', round: 2, category: 'valuation', confidence: 0.85 });
		const f3 = makeFinding({ id: 'f-3', agent_id: 'legal', round: 1, category: 'compliance', confidence: 0.9 });
		const f4 = makeFinding({ id: 'f-4', agent_id: 'legal', round: 2, category: 'compliance', confidence: 0.6 });

		const reactions: Array<Reaction & { finding: Finding }> = [
			{
				id: 'r-1',
				finding_id: 'f-1',
				agent_id: 'legal',
				status: 'reacted',
				reaction: 'Checked compliance',
				created_at: '2026-01-01T00:00:00Z',
				reacted_at: '2026-01-01T00:01:00Z',
				finding: f1,
			},
		];

		const evolution = buildAgentEvolution([f1, f2, f3, f4], reactions);
		const fin = evolution.find((e) => e.agentId === 'financial');
		const leg = evolution.find((e) => e.agentId === 'legal');

		expect(fin?.confidenceTrend).toBe('increasing');
		expect(fin?.categoryShift).toBe(true);
		expect(fin?.rounds[0].reactionsReceived).toBe(1);

		expect(leg?.confidenceTrend).toBe('decreasing');
		expect(leg?.categoryShift).toBe(false);
		expect(leg?.rounds[0].reactionsGiven).toBe(1);
	});
});

describe('buildTagOverlap', () => {
	it('identifies shared tags across agents', () => {
		const findings = [
			makeFinding({ id: 'f-1', agent_id: 'financial', tags: ['growth', 'revenue'] }),
			makeFinding({ id: 'f-2', agent_id: 'operational', tags: ['growth', 'scaling'] }),
		];
		const overlap = buildTagOverlap(findings);
		expect(overlap.sharedTags.some((t) => t.tag === 'growth')).toBe(true);
	});

	it('identifies blind spot tags (single agent, 2+ findings)', () => {
		const findings = [
			makeFinding({ id: 'f-1', agent_id: 'legal', tags: ['compliance'] }),
			makeFinding({ id: 'f-2', agent_id: 'legal', tags: ['compliance'] }),
		];
		const overlap = buildTagOverlap(findings);
		expect(overlap.blindSpotTags.some((t) => t.tag === 'compliance')).toBe(true);
	});

	it('excludes questions and zero-confidence findings', () => {
		const findings = [
			makeFinding({ id: 'f-1', category: 'question', tags: ['test'] }),
			makeFinding({ id: 'f-2', confidence: 0, tags: ['test'] }),
		];
		const overlap = buildTagOverlap(findings);
		expect(overlap.sharedTags).toHaveLength(0);
		expect(overlap.blindSpotTags).toHaveLength(0);
	});
});

describe('empty-input edge cases', () => {
	it('returns safe empty defaults across all analytics builders', () => {
		expect(buildEvidenceChains([], [], [])).toEqual([]);
		expect(buildTensionMap([], [])).toEqual([]);
		expect(buildRiskMatrix([], [], [])).toEqual([]);
		expect(buildConfidenceDistribution([], [])).toEqual({
			high: 0,
			medium: 0,
			low: 0,
			averageConfidence: 0,
			agentAgreement: 0,
		});
		expect(buildDisagreementScore([], [])).toEqual({
			challengeVoteRatio: 0,
			tensionCount: 0,
			unresolvedTensions: 0,
		});
		expect(buildAgentBreakdown([], [], [])).toEqual([]);
		expect(buildSources([])).toEqual([]);
		expect(buildReactionDialogues([], [])).toEqual([]);
		expect(buildConversationThreads([])).toEqual([]);
		expect(buildTagOverlap([])).toEqual({ sharedTags: [], blindSpotTags: [] });
		expect(buildAgentEvolution([], [])).toEqual([]);
	});
});
