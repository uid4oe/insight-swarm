import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CircuitBreakerPort } from '../domain/ports/circuit-breaker.js';
import type { KnowledgeGraphDB } from '../domain/ports/knowledge-graph.js';
import type { RateLimiter } from '../domain/ports/rate-limiter.js';
import type { Connection, Finding, InvestmentThesis, StructuredSummary } from '../domain/types.js';
import { adkGenerate } from './agents/adk-generate.js';
import { answerFollowup } from './followup-service.js';

vi.mock('./agents/adk-generate.js', () => ({
	adkGenerate: vi.fn(),
}));

const makeFinding = (overrides: Partial<Finding> = {}): Finding => ({
	id: 'f-1',
	agent_id: 'financial',
	round: 1,
	category: 'revenue',
	title: 'Revenue grew 45% YoY',
	description: 'ARR reached $1.2B with 128% net dollar retention.',
	confidence: 0.85,
	tags: ['revenue', 'growth'],
	references: [{ url: 'https://example.com/10k', title: 'FY2025 10-K' }, { title: 'Internal Cohort Sheet' }],
	parent_finding_id: null,
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

const makeConnection = (overrides: Partial<Connection> = {}): Connection => ({
	id: 'c-1',
	from_finding_id: 'f-1',
	to_finding_id: 'f-2',
	relationship: 'contradicts',
	strength: 0.9,
	reasoning: 'Aggressive enterprise rollout conflicts with pending EU licensing approval.',
	created_by: 'legal',
	round: 2,
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

const makeThesis = (overrides: Partial<InvestmentThesis> = {}): InvestmentThesis => ({
	id: 't-1',
	title: 'Enterprise expansion drives durable growth',
	thesis: 'Multi-product adoption sustains >30% growth over 18 months if EU compliance clears.',
	evidence: [
		{ finding_id: 'f-1', reasoning: 'Strong ARR growth', relevance: 'primary' },
		{ finding_id: 'f-missing', reasoning: 'Orphaned reference', relevance: 'contextual' },
	],
	connections_used: ['c-1'],
	confidence: 0.78,
	market_size: '$100B',
	timing: '12-18 months',
	risks: ['EU licensing delay', 'Gross margin pressure'],
	votes: [
		{ agent_id: 'operational', vote: 'support', reasoning: 'Infrastructure scales cleanly' },
		{ agent_id: 'legal', vote: 'challenge', reasoning: 'EU DPA missing for tier-1 banks' },
	],
	status: 'proposed',
	created_by: 'financial',
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

const makeSummary = (overrides: Partial<StructuredSummary> = {}): StructuredSummary => ({
	headline: 'Conditional buy: ARR momentum offset by EU licensing risk',
	overview: 'Unit economics are compelling, but EU regulatory clearance gates enterprise expansion.',
	narrative: [],
	themes: [],
	theses: [],
	recommendations: [
		{ action: 'Audit EU data processing agreements', priority: 'high' },
		{ action: 'Validate enterprise churn cohort', priority: 'medium' },
	],
	stats: {
		findings: 2,
		connections: 1,
		theses: 1,
		agentsActive: 2,
		roundsCompleted: 2,
		crossAgentConnectionRate: 1,
		reactionsTotal: 0,
		reactionsCompleted: 0,
		reactionsSkipped: 0,
		conversationThreads: 0,
	},
	evidenceChains: [],
	tensionMap: [
		{
			id: 'c-1',
			findingA: { id: 'f-1', title: 'Revenue grew 45% YoY', agent: 'financial', confidence: 0.85 },
			findingB: { id: 'f-2', title: 'EU licensing bottleneck', agent: 'legal', confidence: 0.8 },
			relationship: 'contradicts',
			reasoning: 'Aggressive enterprise rollout conflicts with pending EU licensing approval.',
			strength: 0.9,
			round: 2,
			createdBy: 'legal',
		},
	],
	riskMatrix: [],
	confidenceDistribution: {
		high: 2,
		medium: 0,
		low: 0,
		averageConfidence: 0.825,
		agentAgreement: 0.5,
	},
	disagreementScore: {
		challengeVoteRatio: 0.5,
		tensionCount: 1,
		unresolvedTensions: 1,
	},
	agentBreakdown: [],
	sources: [],
	reactionDialogues: [],
	conversationThreads: [],
	tagOverlap: { sharedTags: [], blindSpotTags: [] },
	agentEvolution: [],
	...overrides,
});

function createMockDb(overrides: Partial<KnowledgeGraphDB> = {}): KnowledgeGraphDB {
	return {
		queryFindings: vi.fn().mockResolvedValue([]),
		getConnections: vi.fn().mockResolvedValue([]),
		getTheses: vi.fn().mockResolvedValue([]),
		getSavedSummary: vi.fn().mockResolvedValue(null),
		...overrides,
	} as unknown as KnowledgeGraphDB;
}

describe('answerFollowup', () => {
	const mockedAdkGenerate = vi.mocked(adkGenerate);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('assembles a grounded prompt from findings, connections, theses, and summary', async () => {
		const f1 = makeFinding();
		const f2 = makeFinding({
			id: 'f-2',
			agent_id: 'legal',
			round: 2,
			category: 'compliance',
			title: 'EU licensing bottleneck',
			description: 'No EU DPA signed with tier-1 enterprise prospects.',
			confidence: 0.8,
			tags: ['eu', 'compliance'],
			references: [],
		});
		const tensionConn = makeConnection();
		const orphanConn = makeConnection({
			id: 'c-orphan',
			from_finding_id: 'f-1',
			to_finding_id: 'f-unknown',
			relationship: 'supports',
			reasoning: 'Should be skipped because target finding is missing',
		});
		const thesis = makeThesis();
		const unvotedThesis = makeThesis({
			id: 't-2',
			title: 'Self-serve SMB expansion',
			votes: [],
			risks: [],
			evidence: [],
		});
		const summary = makeSummary();

		const db = createMockDb({
			queryFindings: vi.fn().mockResolvedValue([f1, f2]),
			getConnections: vi.fn().mockResolvedValue([tensionConn, orphanConn]),
			getTheses: vi.fn().mockResolvedValue([thesis, unvotedThesis]),
			getSavedSummary: vi.fn().mockResolvedValue(summary),
		});

		mockedAdkGenerate.mockResolvedValue('Direct verdict: EU compliance is the key gating risk.');

		const result = await answerFollowup(
			db,
			'gemini-3.8-flash',
			'task-123',
			'What is the biggest blocker to enterprise growth?',
			'Due diligence on Acme Corp',
		);

		expect(result).toBe('Direct verdict: EU compliance is the key gating risk.');
		expect(db.queryFindings).toHaveBeenCalledWith({ limit: 200 });
		expect(db.getConnections).toHaveBeenCalledTimes(1);
		expect(db.getTheses).toHaveBeenCalledTimes(1);
		expect(db.getSavedSummary).toHaveBeenCalledWith('task-123');

		expect(mockedAdkGenerate).toHaveBeenCalledTimes(1);
		const call = mockedAdkGenerate.mock.calls[0][0];
		expect(call.model).toBe('gemini-3.8-flash');
		expect(call.maxOutputTokens).toBe(4096);
		expect(call.rateLimiter).toBeUndefined();
		expect(call.circuitBreaker).toBeUndefined();

		const prompt = call.userMessage;
		expect(prompt).toContain('The original research request was: "Due diligence on Acme Corp"');
		expect(prompt).toContain('The user\'s question: "What is the biggest blocker to enterprise growth?"');

		expect(prompt).toContain('Headline: Conditional buy: ARR momentum offset by EU licensing risk');
		expect(prompt).toContain(
			'Overview: Unit economics are compelling, but EU regulatory clearance gates enterprise expansion.',
		);
		expect(prompt).toContain(
			'Recommendations: [high] Audit EU data processing agreements; [medium] Validate enterprise churn cohort',
		);

		expect(prompt).toContain('=== FINDINGS (2) ===');
		expect(prompt).toContain(
			'[financial, R1] "Revenue grew 45% YoY" (85%, tags: revenue, growth)\n  ARR reached $1.2B with 128% net dollar retention. | Refs: FY2025 10-K (https://example.com/10k); Internal Cohort Sheet',
		);
		expect(prompt).toContain('[legal, R2] "EU licensing bottleneck" (80%, tags: eu, compliance)');

		expect(prompt).toContain('=== CONNECTIONS (2) ===');
		expect(prompt).toContain(
			'financial:"Revenue grew 45% YoY" --contradicts(0.9)--> legal:"EU licensing bottleneck" — Aggressive enterprise rollout conflicts with pending EU licensing approval.',
		);
		expect(prompt).not.toContain('Should be skipped because target finding is missing');

		expect(prompt).toContain('=== THESES (2) ===');
		expect(prompt).toContain('"Enterprise expansion drives durable growth" by financial (78%)');
		expect(prompt).toContain('Evidence: "Revenue grew 45% YoY" by financial (primary)');
		expect(prompt).not.toContain('Orphaned reference');
		expect(prompt).toContain(
			'Votes: operational: support ("Infrastructure scales cleanly"); legal: challenge ("EU DPA missing for tier-1 banks")',
		);
		expect(prompt).toContain('Risks: EU licensing delay; Gross margin pressure');
		expect(prompt).toContain('"Self-serve SMB expansion" by financial (78%)');
		expect(prompt).toContain('Votes: none');
		expect(prompt).toContain('Risks: none');
	});

	it('falls back cleanly when no saved summary exists', async () => {
		const f1 = makeFinding();
		const db = createMockDb({
			queryFindings: vi.fn().mockResolvedValue([f1]),
			getConnections: vi.fn().mockResolvedValue([]),
			getTheses: vi.fn().mockResolvedValue([]),
			getSavedSummary: vi.fn().mockResolvedValue(null),
		});

		mockedAdkGenerate.mockResolvedValue('Answer grounded in findings only.');

		const result = await answerFollowup(db, 'gemini-3.8-flash', 'task-no-sum', 'Summarize revenue?', 'Analyze Acme');

		expect(result).toBe('Answer grounded in findings only.');
		const prompt = mockedAdkGenerate.mock.calls[0][0].userMessage;
		expect(prompt).toContain('=== ANALYSIS SUMMARY ===\n(No summary available)');
		expect(prompt).toContain('=== FINDINGS (1) ===');
		expect(prompt).toContain('Revenue grew 45% YoY');
	});

	it('handles an empty knowledge graph without throwing', async () => {
		const db = createMockDb();
		mockedAdkGenerate.mockResolvedValue('Insufficient data in the knowledge graph.');

		const result = await answerFollowup(db, 'gemini-3.8-flash', 'task-empty', 'Any risks?', 'Analyze Unknown Co');

		expect(result).toBe('Insufficient data in the knowledge graph.');
		const prompt = mockedAdkGenerate.mock.calls[0][0].userMessage;
		expect(prompt).toContain('=== ANALYSIS SUMMARY ===\n(No summary available)');
		expect(prompt).toContain('=== FINDINGS (0) ===\n(none)');
		expect(prompt).toContain('=== CONNECTIONS (0) ===\n(none)');
		expect(prompt).toContain('=== THESES (0) ===\n(none)');
	});

	it('forwards rateLimiter and circuitBreaker to adkGenerate and propagates failures', async () => {
		const db = createMockDb();
		const rateLimiter: RateLimiter = {
			acquire: vi.fn().mockResolvedValue(undefined),
			backoffMs: vi.fn(),
			backoffAgent: vi.fn(),
		};
		const circuitBreaker: CircuitBreakerPort = {
			check: vi.fn(),
			recordSuccess: vi.fn(),
			recordFailure: vi.fn(),
			isOpen: false,
			currentState: 'closed',
		};

		mockedAdkGenerate.mockResolvedValueOnce('Resilient answer');

		const answer = await answerFollowup(
			db,
			'gemini-2.5-pro',
			'task-resilient',
			'What is the outlook?',
			'Evaluate Acme',
			{ rateLimiter, circuitBreaker },
		);

		expect(answer).toBe('Resilient answer');
		expect(mockedAdkGenerate).toHaveBeenCalledWith(
			expect.objectContaining({
				model: 'gemini-2.5-pro',
				rateLimiter,
				circuitBreaker,
			}),
		);

		mockedAdkGenerate.mockRejectedValueOnce(new Error('Circuit breaker open'));
		await expect(
			answerFollowup(db, 'gemini-2.5-pro', 'task-resilient', 'Retry?', 'Evaluate Acme', {
				rateLimiter,
				circuitBreaker,
			}),
		).rejects.toThrow('Circuit breaker open');
	});
});
