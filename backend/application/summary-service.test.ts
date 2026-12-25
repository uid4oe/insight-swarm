import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeGraphDB } from '../domain/ports/knowledge-graph.js';
import type { Logger } from '../domain/ports/logger.js';
import type { Connection, Finding, InvestmentThesis, Reaction } from '../domain/types.js';
import { adkGenerate } from './agents/adk-generate.js';
import { generateAndSaveSummary, postProcessSummary, repairTruncatedJson } from './summary-service.js';

vi.mock('./agents/adk-generate.js', () => ({
	adkGenerate: vi.fn(),
}));

const makeFinding = (overrides: Partial<Finding> = {}): Finding => ({
	id: 'f-1',
	agent_id: 'financial',
	round: 1,
	category: 'revenue',
	title: 'Revenue grew 45% YoY',
	description: 'ARR reached $1.2B',
	confidence: 0.85,
	tags: ['revenue', 'growth'],
	references: [{ url: 'https://example.com/report', title: 'Annual Report' }],
	parent_finding_id: null,
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

const makeThesis = (overrides: Partial<InvestmentThesis> = {}): InvestmentThesis => ({
	id: 't-1',
	title: 'Enterprise expansion drives durable growth',
	thesis: 'Multi-product adoption expands NRR above 125% over 12 months.',
	evidence: [{ finding_id: 'f-1', reasoning: 'ARR data', relevance: 'primary' }],
	connections_used: [],
	confidence: 0.82,
	market_size: '$100B',
	timing: '12 months',
	risks: ['Churn'],
	votes: [
		{ agent_id: 'operational', vote: 'support', reasoning: 'Scalable' },
		{ agent_id: 'legal', vote: 'support', reasoning: 'Low risk' },
		{ agent_id: 'market', vote: 'support', reasoning: 'Strong demand' },
		{ agent_id: 'management', vote: 'challenge', reasoning: 'Hiring lag' },
	],
	status: 'proposed',
	created_by: 'financial',
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

describe('repairTruncatedJson', () => {
	it('returns null for empty or very short strings', () => {
		expect(repairTruncatedJson('')).toBeNull();
		expect(repairTruncatedJson('{"a":1}')).toBeNull();
	});

	it('handles escaped backslashes before closing quotes correctly', () => {
		// In JSON, "C:\\" ends with an escaped backslash followed by the real closing quote.
		const truncated = '{"headline": "Path C:\\\\", "items": ["a"';
		const repaired = repairTruncatedJson(truncated);
		expect(repaired).not.toBeNull();
		const parsed = JSON.parse(repaired as string);
		expect(parsed).toEqual({ headline: 'Path C:\\', items: ['a'] });
	});

	it('handles truncated string ending with a dangling backslash', () => {
		const truncated = '{"headline": "Trailing escape \\';
		const repaired = repairTruncatedJson(truncated);
		expect(repaired).not.toBeNull();
		const parsed = JSON.parse(repaired as string);
		expect(parsed.headline).toBe('Trailing escape ');
	});

	it('closes nested arrays and objects in LIFO order', () => {
		const truncated = '{"headline": "Verdict", "themes": [{"name": "Growth", "agents": ["financial"';
		const repaired = repairTruncatedJson(truncated);
		expect(repaired).not.toBeNull();
		const parsed = JSON.parse(repaired as string);
		expect(parsed).toEqual({
			headline: 'Verdict',
			themes: [{ name: 'Growth', agents: ['financial'] }],
		});
	});

	it('handles trailing comma, dangling colon, and dangling object keys', () => {
		const withComma = '{"headline": "Verdict", "items": ["a",';
		expect(JSON.parse(repairTruncatedJson(withComma) as string)).toEqual({
			headline: 'Verdict',
			items: ['a'],
		});

		const withColon = '{"headline": "Verdict", "overview":';
		expect(JSON.parse(repairTruncatedJson(withColon) as string)).toEqual({
			headline: 'Verdict',
			overview: null,
		});

		const withPartialFirstKey = '{"headline": "Verdict", "nested": {"partial';
		expect(JSON.parse(repairTruncatedJson(withPartialFirstKey) as string)).toEqual({
			headline: 'Verdict',
			nested: {},
		});

		const withQuotedDanglingKey = '{"headline": "Verdict", "overview"';
		expect(JSON.parse(repairTruncatedJson(withQuotedDanglingKey) as string)).toEqual({
			headline: 'Verdict',
		});
	});
});

describe('postProcessSummary', () => {
	it('validates LLM output with Zod and applies safe defaults for omitted arrays', () => {
		const findings = [makeFinding()];
		const result = postProcessSummary(
			{
				headline: 'Conditional buy: strong ARR offset by margin pressure',
				overview: 'Revenue momentum is real, but gross margin compression needs validation.',
			},
			findings,
			[],
			[],
			[],
		);

		expect(result.headline).toBe('Conditional buy: strong ARR offset by margin pressure');
		expect(result.narrative).toEqual([]);
		expect(result.themes).toEqual([]);
		expect(result.theses).toEqual([]);
		expect(result.recommendations).toEqual([]);
		expect(result.stats.findings).toBe(1);
	});

	it('rejects malformed LLM output missing required headline/overview', () => {
		expect(() => postProcessSummary({}, [makeFinding()], [], [], [])).toThrow();
	});

	it('deduplicates matched real thesis IDs when multiple LLM entries fuzzy-match the same thesis', () => {
		const findings = [
			makeFinding({ id: 'f-1', agent_id: 'financial' }),
			makeFinding({ id: 'f-2', agent_id: 'operational' }),
		];
		const connections: Connection[] = [
			{
				id: 'c-1',
				from_finding_id: 'f-1',
				to_finding_id: 'f-2',
				relationship: 'supports',
				strength: 0.8,
				reasoning: 'Aligned',
				created_by: 'financial',
				round: 1,
				created_at: '2026-01-01T00:00:00Z',
			},
		];
		const realTheses = [
			makeThesis({ id: 't-1', title: 'Enterprise expansion drives durable growth' }),
			makeThesis({
				id: 't-2',
				title: 'Regulatory compliance poses EU delay risk',
				votes: [
					{ agent_id: 'financial', vote: 'challenge', reasoning: 'Overstated' },
					{ agent_id: 'market', vote: 'challenge', reasoning: 'Priced in' },
				],
			}),
		];
		const reactions: Array<Reaction & { finding: Finding }> = [];

		const result = postProcessSummary(
			{
				headline: 'Mixed verdict',
				overview: 'Strong enterprise momentum tempered by EU compliance risk.',
				theses: [
					// Both entries fuzzy-match t-1
					{
						title: 'Enterprise expansion drives durable growth',
						confidence: 0.9,
						consensus: 'contested', // overridden from real votes (3/4 = 0.75 → strong)
						oneLiner: 'First match for t-1',
					},
					{
						title: 'Enterprise expansion drives durable',
						confidence: 0.7,
						consensus: 'mixed',
						oneLiner: 'Duplicate fuzzy match for t-1 — must be dropped',
					},
					// Hallucinated thesis — must be filtered out
					{
						title: 'Completely unrelated fabricated thesis',
						confidence: 0.99,
						consensus: 'strong',
						oneLiner: 'Fabricated',
					},
				],
				narrative: [
					{ round: 1, agent: 'FINANCIAL', action: 'Analyzed revenue', detail: 'ARR hit $1.2B' },
					{ round: 1, agent: 'ghost_agent', action: 'Hallucinated', detail: 'Should be filtered' },
				],
			},
			findings,
			connections,
			realTheses,
			reactions,
		);

		// Exactly 2 theses: t-1 once (deduped) + t-2 appended (omitted by LLM), hallucinated removed
		expect(result.theses).toHaveLength(2);
		expect(result.theses.map((t) => t.id)).toEqual(['t-1', 't-2']);
		expect(result.theses[0].consensus).toBe('strong');
		expect(result.theses[0].oneLiner).toBe('First match for t-1');
		expect(result.theses[1].consensus).toBe('contested');

		// Agent IDs normalized and invalid agents filtered out
		expect(result.narrative).toHaveLength(1);
		expect(result.narrative[0].agent).toBe('financial');
		expect(result.stats.crossAgentConnectionRate).toBe(1);
	});

	it('filters invalid agent IDs from narrative.relatedAgents and guards empty thesis titles from matching', () => {
		const findings = [
			makeFinding({ id: 'f-1', agent_id: 'financial' }),
			makeFinding({ id: 'f-2', agent_id: 'operational' }),
		];
		const realTheses = [makeThesis({ id: 't-1', title: 'Enterprise expansion drives durable growth' })];

		const result = postProcessSummary(
			{
				headline: 'Verdict',
				overview: 'Overview',
				narrative: [
					{
						round: 1,
						agent: 'financial',
						action: 'Connected findings',
						detail: 'Linked ARR with capacity',
						relatedAgents: ['OPERATIONAL', 'hallucinated_agent', 'unknown'],
					},
				],
				theses: [
					// Empty and whitespace titles must NOT match realThesis via includes("")
					{ title: '', confidence: 0.99, consensus: 'strong', oneLiner: 'Bogus empty match' },
					{ title: '   ', confidence: 0.99, consensus: 'strong', oneLiner: 'Bogus blank match' },
				],
			},
			findings,
			[],
			realTheses,
			[],
		);

		expect(result.narrative).toHaveLength(1);
		expect(result.narrative[0].relatedAgents).toEqual(['operational']);

		// Real thesis should be appended with its real text, not paired with the empty-title bogus oneLiner
		expect(result.theses).toHaveLength(1);
		expect(result.theses[0].id).toBe('t-1');
		expect(result.theses[0].title).toBe('Enterprise expansion drives durable growth');
		expect(result.theses[0].oneLiner).not.toBe('Bogus empty match');
	});
});

describe('generateAndSaveSummary', () => {
	const mockedAdkGenerate = vi.mocked(adkGenerate);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	function createMockDb(overrides: Partial<KnowledgeGraphDB> = {}): KnowledgeGraphDB {
		return {
			getSavedSummary: vi.fn().mockResolvedValue(null),
			saveSummary: vi.fn().mockResolvedValue(undefined),
			queryFindings: vi.fn().mockResolvedValue([]),
			getConnections: vi.fn().mockResolvedValue([]),
			getTheses: vi.fn().mockResolvedValue([]),
			getRecentActivity: vi.fn().mockResolvedValue([]),
			getAllReactions: vi.fn().mockResolvedValue([]),
			...overrides,
		} as unknown as KnowledgeGraphDB;
	}

	function createMockLogger(): Logger {
		return {
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
		};
	}

	it('loads inter-agent questions into the summary prompt without distorting finding stats', async () => {
		const finding = makeFinding({ id: 'f-1', agent_id: 'financial', confidence: 0.8 });
		const question = makeFinding({
			id: 'q-1',
			agent_id: 'legal',
			round: 2,
			category: 'question',
			title: 'Does EU AI Act classify this module as high-risk?',
			description: 'Need financial and operational input on customer deployment scope before round 3.',
			confidence: 0,
		});

		const queryFindings = vi.fn().mockImplementation(async (filters?: { category?: string; limit?: number }) => {
			if (filters?.category === 'question') return [question];
			return [finding];
		});
		const db = createMockDb({ queryFindings });
		const logger = createMockLogger();

		mockedAdkGenerate.mockResolvedValue(
			JSON.stringify({
				headline: 'Conditional buy pending EU AI Act classification',
				overview: 'Strong ARR growth faces unresolved regulatory classification risk.',
				narrative: [],
				themes: [],
				theses: [],
				recommendations: [{ action: 'Obtain EU AI Act legal opinion', priority: 'high' }],
			}),
		);

		const summary = await generateAndSaveSummary(db, 'gemini-3.8-flash', 'Evaluate Acme Corp', logger, 'task-q-1');

		expect(summary).not.toBeNull();
		expect(queryFindings).toHaveBeenCalledWith({ limit: 500 });
		expect(queryFindings).toHaveBeenCalledWith({ category: 'question', limit: 100 });

		expect(mockedAdkGenerate).toHaveBeenCalledTimes(1);
		const promptArg = mockedAdkGenerate.mock.calls[0][0].userMessage;
		expect(promptArg).toContain('=== INTER-AGENT QUESTIONS ===');
		expect(promptArg).toContain(
			'R2 legal asked: "Does EU AI Act classify this module as high-risk?" — Need financial and operational input on customer deployment scope before round 3.',
		);

		expect(summary?.stats.findings).toBe(1);
		expect(summary?.stats.agentsActive).toBe(1);
		expect(summary?.confidenceDistribution.averageConfidence).toBeCloseTo(0.8);
		expect(summary?.agentBreakdown).toHaveLength(1);
		expect(summary?.agentBreakdown[0].agentId).toBe('financial');
		expect(db.saveSummary).toHaveBeenCalledWith('task-q-1', summary);
	});

	it('omits the questions section gracefully when question query returns empty or non-question rows', async () => {
		const finding = makeFinding({ id: 'f-1', agent_id: 'financial', category: 'revenue' });
		const db = createMockDb({
			queryFindings: vi.fn().mockResolvedValue([finding]),
		});
		const logger = createMockLogger();

		mockedAdkGenerate.mockResolvedValue(
			JSON.stringify({
				headline: 'Strong revenue trajectory',
				overview: 'Core metrics remain healthy with no open inter-agent questions.',
			}),
		);

		const summary = await generateAndSaveSummary(db, 'gemini-3.8-flash', 'Evaluate Acme Corp', logger, 'task-q-2');

		expect(summary).not.toBeNull();
		const promptArg = mockedAdkGenerate.mock.calls[0][0].userMessage;
		expect(promptArg).not.toContain('=== INTER-AGENT QUESTIONS ===');
		expect(summary?.stats.findings).toBe(1);
	});

	it('deduplicates question rows and excludes questions returned by unfiltered findings queries from stats', async () => {
		const finding = makeFinding({ id: 'f-1', agent_id: 'financial', confidence: 0.9 });
		const question = makeFinding({
			id: 'q-dup',
			agent_id: 'legal',
			round: 2,
			category: 'question',
			title: 'Is SOC 2 Type II certified?',
			description: 'Need verification before enterprise deal close.',
			confidence: 0,
		});

		const queryFindings = vi.fn().mockImplementation(async (filters?: { category?: string; limit?: number }) => {
			if (filters?.category === 'question') return [question, { ...question }];
			// Simulate an unfiltered KnowledgeGraphDB adapter returning question rows alongside regular findings
			return [finding, question];
		});
		const db = createMockDb({ queryFindings });
		const logger = createMockLogger();

		mockedAdkGenerate.mockResolvedValue(
			JSON.stringify({
				headline: 'Proceed pending SOC 2 verification',
				overview: 'Financial profile is strong; security certification remains open.',
			}),
		);

		const summary = await generateAndSaveSummary(db, 'gemini-3.8-flash', 'Evaluate Acme Corp', logger, 'task-q-3');

		expect(summary).not.toBeNull();
		const promptArg = mockedAdkGenerate.mock.calls[0][0].userMessage;
		const occurrences = promptArg.match(/Is SOC 2 Type II certified\?/g) ?? [];
		expect(occurrences).toHaveLength(1);
		expect(summary?.stats.findings).toBe(1);
		expect(summary?.stats.agentsActive).toBe(1);
		expect(summary?.confidenceDistribution.averageConfidence).toBeCloseTo(0.9);
		expect(summary?.agentBreakdown).toHaveLength(1);
		expect(summary?.agentBreakdown[0].agentId).toBe('financial');
	});

	it('handles empty DB mocks and single-call queryFindings stubs without throwing', async () => {
		const queryFindings = vi.fn().mockResolvedValueOnce([]);
		const db = createMockDb({ queryFindings });
		const logger = createMockLogger();

		mockedAdkGenerate.mockResolvedValue(
			JSON.stringify({
				headline: 'Insufficient data collected',
				overview: 'No findings or questions were recorded for this task.',
			}),
		);

		const summary = await generateAndSaveSummary(db, 'gemini-3.8-flash', 'Evaluate Empty Co', logger, 'task-q-empty');

		expect(summary).not.toBeNull();
		expect(summary?.stats.findings).toBe(0);
		expect(summary?.stats.agentsActive).toBe(0);
		expect(summary?.agentBreakdown).toEqual([]);
		const promptArg = mockedAdkGenerate.mock.calls[0][0].userMessage;
		expect(promptArg).not.toContain('=== INTER-AGENT QUESTIONS ===');
	});
});
