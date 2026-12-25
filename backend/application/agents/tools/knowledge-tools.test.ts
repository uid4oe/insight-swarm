import type { FunctionTool } from '@google/adk';
import { describe, expect, it, vi } from 'vitest';
import type { SwarmEventBus } from '../../../domain/ports/event-bus.js';
import type { KnowledgeGraphDB } from '../../../domain/ports/knowledge-graph.js';
import type { Logger } from '../../../domain/ports/logger.js';
import type { Connection, Finding } from '../../../domain/types.js';
import { cosineSimilarity, normalizeCategory } from '../agent-utils.js';
import { WebSearchBudget } from './google-search-limited.js';
import { createKnowledgeTools } from './knowledge-tools.js';
import type { SwarmToolContext } from './types.js';

const makeFinding = (overrides: Partial<Finding> = {}): Finding => ({
	id: 'f-1',
	agent_id: 'financial',
	round: 1,
	category: 'revenue',
	title: 'Revenue grew 40% YoY',
	description: 'ARR hit $500M in FY2025',
	confidence: 0.85,
	tags: ['revenue'],
	references: [],
	parent_finding_id: null,
	created_at: '2026-01-01T00:00:00Z',
	...overrides,
});

function createMockContext(overrides: Partial<SwarmToolContext> = {}) {
	const db = {
		queryFindings: vi.fn().mockResolvedValue([]),
		querySimilarFindingsByAgent: vi.fn().mockResolvedValue([]),
		querySemanticallySimilarFindings: vi.fn().mockResolvedValue([]),
		createFinding: vi.fn().mockImplementation(async (input) => makeFinding({ ...input, id: 'f-new' })),
		createReactionsForFinding: vi.fn().mockResolvedValue(undefined),
		getFinding: vi.fn().mockResolvedValue(null),
		getConnections: vi.fn().mockResolvedValue([]),
		getFindingEmbedding: vi.fn().mockResolvedValue(null),
		createConnection: vi.fn().mockImplementation(async (input) => ({
			id: 'c-new',
			created_at: '2026-01-01T00:00:00Z',
			...input,
		})),
		findTensionCandidates: vi.fn().mockResolvedValue([]),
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

	const embeddingService = {
		generateEmbedding: vi.fn().mockResolvedValue([0.1, 0.2, 0.3]),
	};

	const ctx: SwarmToolContext = {
		agentId: 'financial',
		db,
		eventBus,
		prompt: 'Due diligence on Acme Corp',
		currentRound: 1,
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
		embeddingService,
		...overrides,
	};

	return { ctx, db, eventBus, embeddingService };
}

function getTool(tools: FunctionTool[], name: string): FunctionTool {
	const tool = tools.find((t) => t.name === name);
	if (!tool) throw new Error(`Tool ${name} not found`);
	return tool;
}

describe('cosineSimilarity', () => {
	it('returns 1 for identical vectors and 0 for orthogonal vectors', () => {
		expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1);
		expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBeCloseTo(0);
		expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1);
	});

	it('returns 0 for empty, zero-magnitude, or mismatched-length vectors', () => {
		expect(cosineSimilarity([], [])).toBe(0);
		expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
		expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
	});
});

describe('normalizeCategory', () => {
	it('normalizes mixed casing, ampersands, spaces, hyphens, and punctuation to snake_case', () => {
		expect(normalizeCategory('Legal & Regulatory')).toBe('legal_and_regulatory');
		expect(normalizeCategory('  Go-to-Market Strategy! ')).toBe('go_to_market_strategy');
		expect(normalizeCategory('Unit Economics / Margins')).toBe('unit_economics_margins');
	});
});

describe('knowledge tools', () => {
	describe('write_finding', () => {
		it('blocks duplicate findings exceeding semantic similarity threshold', async () => {
			const { ctx, db } = createMockContext();
			vi.mocked(db.querySimilarFindingsByAgent).mockResolvedValue([
				{ ...makeFinding({ title: 'Existing ARR Finding' }), similarity: 0.92 },
			]);

			const tool = getTool(createKnowledgeTools(ctx), 'write_finding');
			const result = await tool.runAsync({
				args: {
					category: 'Revenue Growth',
					title: 'ARR grew rapidly',
					description: 'ARR grew 40% YoY',
					confidence: 0.8,
					tags: ['revenue'],
				},
				toolContext: {} as never,
			});

			expect(String(result)).toContain('Finding too similar');
			expect(db.createFinding).not.toHaveBeenCalled();
		});

		it('rejects findings below 15% confidence', async () => {
			const { ctx, db } = createMockContext();
			const tool = getTool(createKnowledgeTools(ctx), 'write_finding');
			const result = await tool.runAsync({
				args: {
					category: 'revenue',
					title: 'Weak rumor',
					description: 'Unverified guess',
					confidence: 0.1,
					tags: [],
				},
				toolContext: {} as never,
			});

			expect(String(result)).toContain('below the 15% minimum');
			expect(db.createFinding).not.toHaveBeenCalled();
		});

		it('creates finding with normalized category and emits finding:created', async () => {
			const { ctx, db, eventBus } = createMockContext();
			const tool = getTool(createKnowledgeTools(ctx), 'write_finding');
			const result = await tool.runAsync({
				args: {
					category: 'Unit Economics & Margin',
					title: 'Gross margin reached 78%',
					description: 'Gross margin expanded 400 bps YoY to 78%.',
					confidence: 0.85,
					tags: ['margins'],
				},
				toolContext: {} as never,
			});

			expect(String(result)).toContain('Finding created successfully');
			expect(db.createFinding).toHaveBeenCalledWith(expect.objectContaining({ category: 'unit_economics_and_margin' }));
			expect(eventBus.emit).toHaveBeenCalledWith('finding:created', expect.objectContaining({ agent_id: 'financial' }));
		});
	});

	describe('create_connection', () => {
		it('blocks self-connections where from_finding_id === to_finding_id', async () => {
			const { ctx, db } = createMockContext();
			const tool = getTool(createKnowledgeTools(ctx), 'create_connection');
			const result = await tool.runAsync({
				args: {
					from_finding_id: 'f-1',
					to_finding_id: 'f-1',
					relationship: 'supports',
					strength: 0.8,
					reasoning: 'Self link',
				},
				toolContext: {} as never,
			});

			expect(String(result)).toContain('Cannot connect a finding to itself');
			expect(db.getFinding).not.toHaveBeenCalled();
			expect(db.createConnection).not.toHaveBeenCalled();
		});

		it('checks both from_finding_id and to_finding_id for duplicates (blocks exact dup, allows reverse)', async () => {
			const f1 = makeFinding({ id: 'f-1', agent_id: 'financial', title: 'Finding A' });
			const f2 = makeFinding({ id: 'f-2', agent_id: 'operational', title: 'Finding B' });

			const existingReverse: Connection = {
				id: 'c-existing',
				from_finding_id: 'f-2',
				to_finding_id: 'f-1',
				relationship: 'supports',
				strength: 0.7,
				reasoning: 'B supports A',
				created_by: 'operational',
				round: 1,
				created_at: '2026-01-01T00:00:00Z',
			};

			const { ctx, db } = createMockContext();
			vi.mocked(db.getFinding).mockImplementation(async (id) => (id === 'f-1' ? f1 : id === 'f-2' ? f2 : null));
			vi.mocked(db.getConnections).mockResolvedValue([existingReverse]);

			const tool = getTool(createKnowledgeTools(ctx), 'create_connection');

			// A -> B is NOT a duplicate of B -> A
			const reverseAllowed = await tool.runAsync({
				args: {
					from_finding_id: 'f-1',
					to_finding_id: 'f-2',
					relationship: 'supports',
					strength: 0.8,
					reasoning: 'A supports B',
				},
				toolContext: {} as never,
			});
			expect(String(reverseAllowed)).toContain('Connection created successfully');
			expect(db.createConnection).toHaveBeenCalledTimes(1);

			// Exact duplicate B -> A IS blocked
			const exactDup = await tool.runAsync({
				args: {
					from_finding_id: 'f-2',
					to_finding_id: 'f-1',
					relationship: 'supports',
					strength: 0.8,
					reasoning: 'Duplicate',
				},
				toolContext: {} as never,
			});
			expect(String(exactDup)).toContain('Connection already exists');
			expect(db.createConnection).toHaveBeenCalledTimes(1);
		});
	});

	describe('find_tensions', () => {
		it('reuses cached ctx.promptEmbedding without calling embeddingService', async () => {
			const cachedEmbedding = [0.5, 0.5, 0.5];
			const { ctx, db, embeddingService } = createMockContext({ promptEmbedding: cachedEmbedding });

			const tool = getTool(createKnowledgeTools(ctx), 'find_tensions');
			await tool.runAsync({ args: { limit: 3 }, toolContext: {} as never });

			expect(embeddingService.generateEmbedding).not.toHaveBeenCalled();
			expect(db.findTensionCandidates).toHaveBeenCalledWith('financial', cachedEmbedding, 3, 0.4);
		});

		it('falls back to embeddingService when promptEmbedding is null', async () => {
			const { ctx, db, embeddingService } = createMockContext({ promptEmbedding: null });

			const tool = getTool(createKnowledgeTools(ctx), 'find_tensions');
			await tool.runAsync({ args: {}, toolContext: {} as never });

			expect(embeddingService.generateEmbedding).toHaveBeenCalledWith('Due diligence on Acme Corp');
			expect(db.findTensionCandidates).toHaveBeenCalledWith('financial', [0.1, 0.2, 0.3], 5, 0.4);
		});
	});
});
