import type { FunctionTool } from '@google/adk';
import { describe, expect, it, vi } from 'vitest';
import type { SwarmEventBus } from '../../../domain/ports/event-bus.js';
import type { KnowledgeGraphDB } from '../../../domain/ports/knowledge-graph.js';
import type { Logger } from '../../../domain/ports/logger.js';
import type { Finding, InvestmentThesis, Reaction } from '../../../domain/types.js';
import { createCollaborationTools } from './collaboration-tools.js';
import { WebSearchBudget } from './google-search-limited.js';
import type { SwarmToolContext } from './types.js';

const makeFinding = (overrides: Partial<Finding> = {}): Finding => ({
	id: 'f-1',
	agent_id: 'financial',
	round: 1,
	category: 'revenue',
	title: 'Revenue hit $500M ARR',
	description: 'ARR grew 40% YoY to $500M.',
	confidence: 0.85,
	tags: ['revenue'],
	references: [],
	parent_finding_id: null,
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

const makeThesis = (overrides: Partial<InvestmentThesis> = {}): InvestmentThesis => ({
	id: 't-1',
	title: 'Durable enterprise expansion',
	thesis: 'Company reaches $700M ARR within 12 months unless churn exceeds 15%.',
	evidence: [],
	connections_used: [],
	confidence: 0.8,
	market_size: null,
	timing: null,
	risks: [],
	votes: [],
	status: 'proposed',
	created_by: 'operational',
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

function createMockContext(overrides: Partial<SwarmToolContext> = {}) {
	const db = {
		getReaction: vi.fn().mockResolvedValue(null),
		completeReaction: vi.fn().mockResolvedValue(undefined),
		getFinding: vi.fn().mockResolvedValue(null),
		queryFindings: vi.fn().mockResolvedValue([]),
		queryFindingsByIds: vi.fn().mockResolvedValue([]),
		querySimilarFindingsByAgent: vi.fn().mockResolvedValue([]),
		createFinding: vi.fn().mockImplementation(async (input) => makeFinding({ ...input, id: 'f-new' })),
		createReactionsForFinding: vi.fn().mockResolvedValue(undefined),
		getPendingReactions: vi.fn().mockResolvedValue([]),
		getTheses: vi.fn().mockResolvedValue([]),
		getThesis: vi.fn().mockResolvedValue(null),
		getThesisEmbedding: vi.fn().mockResolvedValue(null),
		createThesis: vi.fn().mockImplementation(async (input) => ({
			thesis: makeThesis({ ...input, risks: input.risks ?? [], id: 't-new' }),
			created: true,
		})),
		voteOnThesis: vi.fn().mockResolvedValue(undefined),
		markAgentReady: vi.fn().mockResolvedValue(undefined),
		logActivity: vi.fn().mockResolvedValue(undefined),
	} as unknown as KnowledgeGraphDB;

	const eventBus = {
		emit: vi.fn(),
		on: vi.fn(),
		off: vi.fn(),
		close: vi.fn(),
		isClosed: false,
	} as unknown as SwarmEventBus;

	const logger: Logger = {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};

	const ctx: SwarmToolContext = {
		agentId: 'financial',
		db,
		eventBus,
		prompt: 'Due diligence on Acme Corp',
		currentRound: 2,
		config: {
			maxFindingsPerRound: 5,
			maxRounds: 4,
			maxTheses: 8,
			googleSearchEnabled: false,
			googleSearchMaxPerRound: 3,
			geminiModel: 'gemini-3.8-flash',
		},
		rateLimiter: { acquire: vi.fn(), backoffMs: vi.fn(), backoffAgent: vi.fn() },
		logger,
		webSearchBudget: new WebSearchBudget(),
		shuttingDown: false,
		timedOut: false,
		embeddingService: { generateEmbedding: vi.fn().mockResolvedValue([0.1, 0.2, 0.3]) },
		...overrides,
	};

	return { ctx, db, eventBus };
}

function getTool(tools: FunctionTool[], name: string): FunctionTool {
	const tool = tools.find((t) => t.name === name);
	if (!tool) throw new Error(`Tool ${name} not found`);
	return tool;
}

describe('collaboration tools', () => {
	describe('react_to_finding', () => {
		it('still emits reaction:completed and logs activity when follow-up finding is skipped as duplicate', async () => {
			const original = makeFinding({ id: 'f-orig', agent_id: 'legal', title: 'GDPR exposure' });
			const reactionRow: Reaction = {
				id: 'r-1',
				finding_id: 'f-orig',
				agent_id: 'financial',
				status: 'pending',
				reaction: null,
				created_at: '2026-01-01T00:00:00Z',
				reacted_at: null,
			};

			const { ctx, db, eventBus } = createMockContext();
			vi.mocked(db.getReaction).mockResolvedValue(reactionRow);
			vi.mocked(db.getFinding).mockResolvedValue(original);
			vi.mocked(db.querySimilarFindingsByAgent).mockResolvedValue([
				{ ...makeFinding({ title: 'Existing GDPR cost estimate' }), similarity: 0.91 },
			]);

			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'react_to_finding');
			const result = await tool.runAsync({
				args: {
					reaction_id: 'r-1',
					reaction_text: 'Fines could reduce EBITDA by 4%.',
					create_followup_finding: true,
					followup: {
						category: 'legal_risk',
						title: 'GDPR fine impact',
						description: 'Potential 4% EBITDA hit.',
						confidence: 0.75,
						tags: ['gdpr'],
					},
				},
				toolContext: {} as never,
			});

			expect(String(result)).toContain('Follow-up finding skipped');
			expect(db.createFinding).not.toHaveBeenCalled();
			expect(eventBus.emit).toHaveBeenCalledWith(
				'reaction:completed',
				expect.objectContaining({
					agent_id: 'financial',
					finding: original,
					reaction: expect.objectContaining({ status: 'reacted', reaction: 'Fines could reduce EBITDA by 4%.' }),
				}),
			);
			expect(db.logActivity).toHaveBeenCalledWith(
				'financial',
				2,
				'react_to_finding',
				expect.stringContaining('GDPR exposure'),
			);
		});
	});

	describe('post_question', () => {
		it('creates a question finding and reactions without emitting finding:created', async () => {
			const { ctx, db, eventBus } = createMockContext();
			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'post_question');

			const result = await tool.runAsync({
				args: {
					question: 'Does the EU AI Act classify this module as high-risk?',
					target_agents: ['legal'],
				},
				toolContext: {} as never,
			});

			expect(String(result)).toContain('Question posted successfully');
			expect(db.createFinding).toHaveBeenCalledWith(expect.objectContaining({ category: 'question' }));
			expect(db.createReactionsForFinding).toHaveBeenCalledWith('f-new', 'financial', ['legal']);
			expect(eventBus.emit).not.toHaveBeenCalledWith('finding:created', expect.anything());
			expect(eventBus.emit).toHaveBeenCalledWith(
				'activity:logged',
				expect.objectContaining({ action: 'post_question' }),
			);
		});
	});

	describe('create_thesis', () => {
		it('enforces >= 3 findings and >= 2 distinct agents', async () => {
			const { ctx, db } = createMockContext();
			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'create_thesis');

			// Fewer than 3 findings
			vi.mocked(db.queryFindingsByIds).mockResolvedValue([
				makeFinding({ id: 'f-1', agent_id: 'financial' }),
				makeFinding({ id: 'f-2', agent_id: 'operational' }),
			]);
			const tooFew = await tool.runAsync({
				args: {
					title: 'Too few findings',
					thesis: 'Growth continues',
					evidence_finding_ids: ['f-1', 'f-2'],
					confidence: 0.8,
				},
				toolContext: {} as never,
			});
			expect(String(tooFew)).toContain('at least 3 evidence findings');

			// 3 findings but all from same agent
			vi.mocked(db.queryFindingsByIds).mockResolvedValue([
				makeFinding({ id: 'f-1', agent_id: 'financial' }),
				makeFinding({ id: 'f-2', agent_id: 'financial' }),
				makeFinding({ id: 'f-3', agent_id: 'financial' }),
			]);
			const singleAgent = await tool.runAsync({
				args: {
					title: 'Single agent thesis',
					thesis: 'Growth continues',
					evidence_finding_ids: ['f-1', 'f-2', 'f-3'],
					confidence: 0.8,
				},
				toolContext: {} as never,
			});
			expect(String(singleAgent)).toContain('at least 2 different agents');
			expect(db.createThesis).not.toHaveBeenCalled();
		});

		it('creates thesis and emits thesis:created with valid multi-agent evidence', async () => {
			const { ctx, db, eventBus } = createMockContext();
			vi.mocked(db.queryFindingsByIds).mockResolvedValue([
				makeFinding({ id: 'f-1', agent_id: 'financial' }),
				makeFinding({ id: 'f-2', agent_id: 'operational' }),
				makeFinding({ id: 'f-3', agent_id: 'market' }),
			]);

			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'create_thesis');
			const result = await tool.runAsync({
				args: {
					title: 'Scalable enterprise growth',
					thesis: 'ARR reaches $500M with durable margins.',
					evidence_finding_ids: ['f-1', 'f-2', 'f-3'],
					confidence: 0.85,
				},
				toolContext: {} as never,
			});

			expect(String(result)).toContain('Thesis created successfully');
			expect(db.createThesis).toHaveBeenCalledTimes(1);
			expect(eventBus.emit).toHaveBeenCalledWith('thesis:created', expect.any(Object));
		});

		it('does not emit thesis:created when DB reports a duplicate-title conflict', async () => {
			const { ctx, db, eventBus } = createMockContext();
			vi.mocked(db.queryFindingsByIds).mockResolvedValue([
				makeFinding({ id: 'f-1', agent_id: 'financial' }),
				makeFinding({ id: 'f-2', agent_id: 'operational' }),
				makeFinding({ id: 'f-3', agent_id: 'market' }),
			]);
			vi.mocked(db.createThesis).mockResolvedValue({
				thesis: makeThesis({ id: 't-existing', title: 'Scalable enterprise growth' }),
				created: false,
			});

			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'create_thesis');
			const result = await tool.runAsync({
				args: {
					title: 'Scalable enterprise growth',
					thesis: 'ARR reaches $500M with durable margins.',
					evidence_finding_ids: ['f-1', 'f-2', 'f-3'],
					confidence: 0.85,
				},
				toolContext: {} as never,
			});

			expect(String(result)).toContain('already exists');
			expect(eventBus.emit).not.toHaveBeenCalledWith('thesis:created', expect.anything());
			expect(db.logActivity).not.toHaveBeenCalledWith('financial', 2, 'create_thesis', expect.anything());
		});
	});

	describe('vote_on_thesis', () => {
		it('blocks self-votes on own thesis', async () => {
			const { ctx, db } = createMockContext();
			vi.mocked(db.getThesis).mockResolvedValue(makeThesis({ id: 't-own', created_by: 'financial' }));

			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'vote_on_thesis');
			const result = await tool.runAsync({
				args: { thesis_id: 't-own', vote: 'support', reasoning: 'I agree with myself' },
				toolContext: {} as never,
			});

			expect(String(result)).toContain('cannot vote on your own thesis');
			expect(db.voteOnThesis).not.toHaveBeenCalled();
		});

		it('blocks duplicate votes from the same agent', async () => {
			const { ctx, db } = createMockContext();
			vi.mocked(db.getThesis).mockResolvedValue(
				makeThesis({
					id: 't-1',
					created_by: 'operational',
					votes: [{ agent_id: 'financial', vote: 'support', reasoning: 'Already voted' }],
				}),
			);

			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'vote_on_thesis');
			const result = await tool.runAsync({
				args: { thesis_id: 't-1', vote: 'challenge', reasoning: 'Changed mind' },
				toolContext: {} as never,
			});

			expect(String(result)).toContain('already voted');
			expect(db.voteOnThesis).not.toHaveBeenCalled();
		});

		it('records challenge vote, emits thesis:voted, and logs thesis_challenge activity', async () => {
			const { ctx, db, eventBus } = createMockContext();
			const before = makeThesis({ id: 't-1', created_by: 'operational', votes: [] });
			const after = makeThesis({
				id: 't-1',
				created_by: 'operational',
				votes: [{ agent_id: 'financial', vote: 'challenge', reasoning: 'Margin risk understated' }],
			});
			vi.mocked(db.getThesis).mockResolvedValueOnce(before).mockResolvedValueOnce(after);

			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'vote_on_thesis');
			const result = await tool.runAsync({
				args: { thesis_id: 't-1', vote: 'challenge', reasoning: 'Margin risk understated' },
				toolContext: {} as never,
			});

			expect(String(result)).toContain('Vote recorded');
			expect(db.voteOnThesis).toHaveBeenCalledTimes(1);
			expect(eventBus.emit).toHaveBeenCalledWith('thesis:voted', expect.objectContaining({ thesis: after }));
			expect(db.logActivity).toHaveBeenCalledWith(
				'financial',
				2,
				'thesis_challenge',
				expect.stringContaining('Margin risk understated'),
			);
		});

		it('filters nonexistent supporting_finding_ids before storing the vote', async () => {
			const { ctx, db } = createMockContext();
			const before = makeThesis({ id: 't-1', created_by: 'operational', votes: [] });
			const after = makeThesis({
				id: 't-1',
				created_by: 'operational',
				votes: [
					{
						agent_id: 'financial',
						vote: 'support',
						reasoning: 'Backed by ARR finding',
						supporting_evidence: ['f-real'],
					},
				],
			});
			vi.mocked(db.getThesis).mockResolvedValueOnce(before).mockResolvedValueOnce(after);
			vi.mocked(db.queryFindingsByIds).mockResolvedValue([makeFinding({ id: 'f-real' })]);

			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'vote_on_thesis');
			const result = await tool.runAsync({
				args: {
					thesis_id: 't-1',
					vote: 'support',
					reasoning: 'Backed by ARR finding',
					supporting_finding_ids: ['f-real', 'f-hallucinated', 'f-real'],
				},
				toolContext: {} as never,
			});

			expect(String(result)).toContain('Vote recorded');
			expect(String(result)).toContain('Ignored 1 nonexistent');
			expect(db.queryFindingsByIds).toHaveBeenCalledWith(['f-real', 'f-hallucinated']);
			expect(db.voteOnThesis).toHaveBeenCalledWith('t-1', {
				agent_id: 'financial',
				vote: 'support',
				reasoning: 'Backed by ARR finding',
				supporting_evidence: ['f-real'],
			});
		});

		it('omits supporting_evidence when all supporting_finding_ids are nonexistent', async () => {
			const { ctx, db } = createMockContext();
			const before = makeThesis({ id: 't-1', created_by: 'operational', votes: [] });
			const after = makeThesis({
				id: 't-1',
				created_by: 'operational',
				votes: [{ agent_id: 'financial', vote: 'support', reasoning: 'Reason' }],
			});
			vi.mocked(db.getThesis).mockResolvedValueOnce(before).mockResolvedValueOnce(after);
			vi.mocked(db.queryFindingsByIds).mockResolvedValue([]);

			const tool = getTool(createCollaborationTools(ctx, vi.fn()), 'vote_on_thesis');
			await tool.runAsync({
				args: {
					thesis_id: 't-1',
					vote: 'support',
					reasoning: 'Reason',
					supporting_finding_ids: ['f-fake-1', 'f-fake-2'],
				},
				toolContext: {} as never,
			});

			expect(db.voteOnThesis).toHaveBeenCalledWith('t-1', {
				agent_id: 'financial',
				vote: 'support',
				reasoning: 'Reason',
			});
		});
	});
});
