import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { formatVector, PostgresKnowledgeGraph } from './pg-knowledge-graph.js';

describe('formatVector', () => {
	it('formats a valid 768-dimensional finite vector', () => {
		const vec = Array.from({ length: 768 }, (_, i) => i * 0.001);
		const formatted = formatVector(vec);
		expect(formatted.startsWith('[0,0.001,')).toBe(true);
		expect(formatted.endsWith(']')).toBe(true);
	});

	it('rejects wrong dimensions and non-finite elements', () => {
		expect(() => formatVector([0.1, 0.2])).toThrow(/Invalid embedding length/);
		const badVec = Array.from({ length: 768 }, () => 0.1);
		badVec[42] = Number.NaN;
		expect(() => formatVector(badVec)).toThrow(/Invalid embedding value at index 42/);
		badVec[42] = Number.POSITIVE_INFINITY;
		expect(() => formatVector(badVec)).toThrow(/Invalid embedding value at index 42/);
	});
});

describe('PostgresKnowledgeGraph edge cases', () => {
	it('returns default round 1 active state when round_state table has no rows yet', async () => {
		const pool = {
			query: vi.fn().mockResolvedValue({ rows: [] }),
		} as unknown as pg.Pool;

		const db = PostgresKnowledgeGraph.forExistingTask(pool, 'task-queued');
		const state = await db.getRoundState();
		expect(state).toMatchObject({
			round_number: 1,
			round_phase: 'active',
			agents_ready: [],
		});
	});

	it('early-returns in createReactionsForFinding without opening a transaction when no targets exist', async () => {
		const connect = vi.fn();
		const pool = {
			query: vi.fn().mockResolvedValue({ rows: [{ agent_id: 'financial' }] }),
			connect,
		} as unknown as pg.Pool;

		const db = PostgresKnowledgeGraph.forExistingTask(pool, 'task-1');
		await db.createReactionsForFinding('f-1', 'financial');
		expect(connect).not.toHaveBeenCalled();
	});

	it('advanceRound locks lowest active round (ASC), checks living readiness, and does not bulk-update agent_status', async () => {
		const clientQueries: string[] = [];
		const client = {
			query: vi.fn().mockImplementation(async (sql: string) => {
				clientQueries.push(sql);
				if (sql.includes('FOR UPDATE')) {
					return {
						rows: [
							{
								task_id: 'task-1',
								round_number: 1,
								round_phase: 'active',
								agents_ready: ['financial', 'legal'],
								started_at: new Date('2026-01-01T00:00:00Z'),
							},
						],
					};
				}
				if (sql.includes('FROM agent_status')) {
					return {
						rows: [{ agent_id: 'financial' }, { agent_id: 'legal' }],
					};
				}
				return { rows: [] };
			}),
			release: vi.fn(),
		};

		const poolQueries: string[] = [];
		const pool = {
			connect: vi.fn().mockResolvedValue(client),
			query: vi.fn().mockImplementation(async (sql: string) => {
				poolQueries.push(sql);
				return {
					rows: [
						{
							task_id: 'task-1',
							round_number: 2,
							round_phase: 'active',
							agents_ready: [],
							started_at: new Date('2026-01-01T00:01:00Z'),
						},
					],
				};
			}),
		} as unknown as pg.Pool;

		const db = PostgresKnowledgeGraph.forExistingTask(pool, 'task-1');
		const nextState = await db.advanceRound();

		expect(nextState.round_number).toBe(2);
		expect(clientQueries.some((q) => q.includes('ORDER BY round_number ASC LIMIT 1') && q.includes('FOR UPDATE'))).toBe(
			true,
		);
		expect(clientQueries.some((q) => q.includes("UPDATE round_state SET round_phase = 'complete'"))).toBe(true);
		// Must NOT clobber agent_status across peers
		expect(poolQueries.some((q) => q.includes('UPDATE agent_status'))).toBe(false);
		expect(clientQueries.some((q) => q.includes('UPDATE agent_status'))).toBe(false);
	});

	it('advanceRound refuses to advance when locked active round is not yet ready for all living agents', async () => {
		const clientQueries: string[] = [];
		const client = {
			query: vi.fn().mockImplementation(async (sql: string) => {
				clientQueries.push(sql);
				if (sql.includes('FOR UPDATE')) {
					return {
						rows: [
							{
								task_id: 'task-1',
								round_number: 2,
								round_phase: 'active',
								agents_ready: [],
								started_at: new Date('2026-01-01T00:01:00Z'),
							},
						],
					};
				}
				if (sql.includes('FROM agent_status')) {
					return {
						rows: [{ agent_id: 'financial' }, { agent_id: 'legal' }],
					};
				}
				return { rows: [] };
			}),
			release: vi.fn(),
		};

		const pool = {
			connect: vi.fn().mockResolvedValue(client),
			query: vi.fn().mockResolvedValue({
				rows: [
					{
						task_id: 'task-1',
						round_number: 2,
						round_phase: 'active',
						agents_ready: [],
						started_at: new Date('2026-01-01T00:01:00Z'),
					},
				],
			}),
		} as unknown as pg.Pool;

		const db = PostgresKnowledgeGraph.forExistingTask(pool, 'task-1');
		const state = await db.advanceRound();

		expect(state.round_number).toBe(2);
		expect(clientQueries.some((q) => q.includes('UPDATE round_state'))).toBe(false);
		expect(clientQueries.some((q) => q.includes('INSERT INTO round_state'))).toBe(false);
	});

	it('createThesis reports created=true on insert and created=false on duplicate title conflict', async () => {
		const thesisRow = {
			id: 't-1',
			task_id: 'task-1',
			title: 'Durable moat',
			thesis: 'Moat holds for 5 years',
			evidence: [],
			connections_used: [],
			confidence: 0.8,
			market_size: null,
			timing: null,
			risks: [],
			votes: [],
			status: 'proposed',
			created_by: 'financial',
			created_at: new Date('2026-01-01T00:00:00Z'),
		};

		const insertPool = {
			query: vi.fn().mockResolvedValueOnce({ rows: [thesisRow] }),
		} as unknown as pg.Pool;
		const db1 = PostgresKnowledgeGraph.forExistingTask(insertPool, 'task-1');
		const created = await db1.createThesis({
			title: 'Durable moat',
			thesis: 'Moat holds for 5 years',
			evidence: [],
			connections_used: [],
			confidence: 0.8,
			created_by: 'financial',
		});
		expect(created.created).toBe(true);
		expect(created.thesis.id).toBe('t-1');

		const conflictPool = {
			query: vi
				.fn()
				.mockResolvedValueOnce({ rows: [] })
				.mockResolvedValueOnce({ rows: [thesisRow] }),
		} as unknown as pg.Pool;
		const db2 = PostgresKnowledgeGraph.forExistingTask(conflictPool, 'task-1');
		const conflicted = await db2.createThesis({
			title: 'Durable moat',
			thesis: 'Duplicate attempt',
			evidence: [],
			connections_used: [],
			confidence: 0.7,
			created_by: 'market',
		});
		expect(conflicted.created).toBe(false);
		expect(conflicted.thesis.id).toBe('t-1');
	});

	it('queryFindingsByIds orders deterministically and getReactionChains guards against cycles', async () => {
		const queries: string[] = [];
		const pool = {
			query: vi.fn().mockImplementation(async (sql: string) => {
				queries.push(sql);
				return { rows: [] };
			}),
		} as unknown as pg.Pool;

		const db = PostgresKnowledgeGraph.forExistingTask(pool, 'task-1');
		await db.queryFindingsByIds(['f-1', 'f-2']);
		await db.getReactionChains(['f-1']);

		expect(queries[0]).toContain('ORDER BY created_at ASC, id ASC');
		expect(queries[1]).toContain('visited_ids');
		expect(queries[1]).toContain('NOT (p.id = ANY(c.visited_ids))');
	});

	it('uses INSERT ... RETURNING * in createFinding and createConnection without follow-up SELECT queries', async () => {
		const findingRow = {
			id: 'f-ret',
			task_id: 'task-1',
			agent_id: 'financial',
			round: 1,
			category: 'valuation',
			title: 'Strong ARR',
			description: 'ARR reached $1B',
			confidence: 0.9,
			tags: ['revenue'],
			references: [],
			parent_finding_id: null,
			created_at: new Date('2026-01-01T00:00:00Z'),
		};
		const connRow = {
			id: 'c-ret',
			task_id: 'task-1',
			from_finding_id: 'f-1',
			to_finding_id: 'f-2',
			relationship: 'supports',
			strength: 0.85,
			reasoning: 'Aligned',
			created_by: 'financial',
			round: 1,
			created_at: new Date('2026-01-01T00:00:00Z'),
		};

		const queries: string[] = [];
		const pool = {
			query: vi.fn().mockImplementation(async (sql: string) => {
				queries.push(sql);
				if (sql.includes('INSERT INTO findings')) return { rows: [findingRow] };
				if (sql.includes('INSERT INTO connections')) return { rows: [connRow] };
				return { rows: [] };
			}),
		} as unknown as pg.Pool;

		const db = PostgresKnowledgeGraph.forExistingTask(pool, 'task-1');
		const createdFinding = await db.createFinding({
			agent_id: 'financial',
			round: 1,
			category: 'valuation',
			title: 'Strong ARR',
			description: 'ARR reached $1B',
			confidence: 0.9,
			tags: ['revenue'],
		});
		expect(createdFinding.id).toBe('f-ret');
		expect(queries[0]).toContain('RETURNING *');
		expect(queries.some((q) => q.startsWith('SELECT * FROM findings'))).toBe(false);

		const createdConn = await db.createConnection({
			from_finding_id: 'f-1',
			to_finding_id: 'f-2',
			relationship: 'supports',
			strength: 0.85,
			reasoning: 'Aligned',
			created_by: 'financial',
			round: 1,
		});
		expect(createdConn.id).toBe('c-ret');
		expect(queries[2]).toContain('RETURNING *');
		expect(queries.some((q) => q.startsWith('SELECT * FROM connections'))).toBe(false);
	});

	it('bulk-inserts reactions via unnest in createReactionsForFinding and maps joined reaction rows', async () => {
		const calls: Array<{ sql: string; params: unknown[] }> = [];
		const reactionRow = {
			id: 'r-1',
			finding_id: 'f-1',
			agent_id: 'legal',
			status: 'pending',
			reaction: null,
			created_at: new Date('2026-01-01T00:00:00Z'),
			reacted_at: null,
			f_id: 'f-1',
			f_task_id: 'task-1',
			f_agent_id: 'financial',
			f_round: 1,
			f_category: 'revenue',
			f_title: 'ARR grew',
			f_description: 'Details',
			f_confidence: 0.85,
			f_tags: ['revenue'],
			f_references: [],
			f_parent_finding_id: null,
			f_created_at: new Date('2026-01-01T00:00:00Z'),
		};

		const pool = {
			query: vi.fn().mockImplementation(async (sql: string, params: unknown[]) => {
				calls.push({ sql, params });
				if (sql.includes('FROM agent_status')) {
					return { rows: [{ agent_id: 'financial' }, { agent_id: 'legal' }, { agent_id: 'market' }] };
				}
				if (sql.includes('FROM reactions_needed r')) {
					return { rows: [reactionRow] };
				}
				if (sql.includes('SELECT embedding FROM findings')) {
					return { rows: [{ embedding: '[0.1,0.2,0.3]' }] };
				}
				if (sql.includes('SELECT embedding FROM theses')) {
					return { rows: [{ embedding: [0.4, 0.5] }] };
				}
				return { rows: [] };
			}),
		} as unknown as pg.Pool;

		const db = PostgresKnowledgeGraph.forExistingTask(pool, 'task-1');
		await db.createReactionsForFinding('f-1', 'financial');

		expect(calls[1].sql).toContain('unnest($1::text[], $4::text[])');
		expect(calls[1].params[3]).toEqual(['legal', 'market']);
		expect((calls[1].params[0] as string[]).length).toBe(2);

		const pending = await db.getPendingReactions('legal');
		expect(pending).toHaveLength(1);
		expect(pending[0].finding.id).toBe('f-1');

		const all = await db.getAllReactions();
		expect(all).toHaveLength(1);
		expect(all[0].finding.title).toBe('ARR grew');

		expect(await db.getFindingEmbedding('f-1')).toEqual([0.1, 0.2, 0.3]);
		expect(await db.getThesisEmbedding('t-1')).toEqual([0.4, 0.5]);
	});
});
