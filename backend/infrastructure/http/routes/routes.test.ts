import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { AppContainer } from '../../../application/container.js';
import type { SwarmTask } from '../../../application/types.js';
import type { KnowledgeGraphDB } from '../../../domain/ports/knowledge-graph.js';
import type { Logger } from '../../../domain/ports/logger.js';
import type { Connection, Finding, InvestmentThesis, StructuredSummary } from '../../../domain/types.js';
import { PostgresKnowledgeGraph } from '../../db/pg-knowledge-graph.js';
import type { TaskQueue } from '../../messaging/task-queue.js';
import { createApp } from '../server.js';
import { TaskRegistry } from '../task-registry.js';
import type { RouteDeps, TaskSummary } from '../types.js';
import { deriveTitle, selectAgentsByPrompt } from './task-routes.js';
import { isValidEntityId } from './validation.js';

function createMockDeps() {
	const logger: Logger = {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};

	const client = {
		query: vi.fn().mockResolvedValue({ rows: [], rowCount: 1 }),
		release: vi.fn(),
	};

	const pool = {
		connect: vi.fn().mockResolvedValue(client),
		query: vi.fn().mockResolvedValue({ rows: [], rowCount: 1 }),
	} as unknown as pg.Pool;

	const events = new EventEmitter();
	const taskRegistry = {
		get: vi.fn().mockReturnValue(undefined),
		getManifestEntry: vi.fn().mockResolvedValue(undefined),
		getAllSummaries: vi.fn().mockResolvedValue([]),
		getAgentMeta: vi.fn().mockResolvedValue(null),
		notifyChange: vi.fn(),
		events,
	} as unknown as TaskRegistry;

	const taskQueue = {
		publish: vi.fn().mockResolvedValue(undefined),
	} as unknown as TaskQueue;

	const container = {
		config: {
			maxFindingsPerRound: 5,
			maxReactionsPerRound: 8,
			maxTurnsPerRound: 15,
			maxRounds: 4,
			thesisThreshold: 3,
			maxTheses: 8,
			geminiModel: 'gemini-3.8-flash',
			adkDebug: false,
			googleSearchEnabled: true,
			googleSearchMaxPerRound: 3,
			adkRunTimeoutMs: 180000,
		},
		createLogger: vi.fn().mockReturnValue(logger),
		rateLimiter: { acquire: vi.fn(), backoffMs: vi.fn(), backoffAgent: vi.fn() },
		circuitBreaker: {
			check: vi.fn(),
			recordSuccess: vi.fn(),
			recordFailure: vi.fn(),
			isOpen: false,
			currentState: 'closed',
		},
		embeddingService: { generateEmbedding: vi.fn().mockResolvedValue([]) },
		openKnowledgeGraph: vi.fn((taskId: string) => PostgresKnowledgeGraph.forExistingTask(pool, taskId)),
		updateTaskStatus: vi.fn().mockResolvedValue(undefined),
		saveAgentMeta: vi.fn().mockResolvedValue(undefined),
		shutdown: vi.fn().mockResolvedValue(undefined),
	} as unknown as AppContainer;

	const deps: RouteDeps = { container, taskRegistry, taskQueue, pool };
	return { deps, client, pool, taskRegistry, taskQueue, container, logger };
}

describe('selectAgentsByPrompt and deriveTitle', () => {
	it('uses word-boundary regexes so substrings like ip/sec/arr/cto do not false-match', () => {
		// "Stripe" contains "ip" — must NOT trigger legal
		const stripeAgents = selectAgentsByPrompt('Evaluate Stripe revenue and market growth');
		expect(stripeAgents).toContain('financial');
		expect(stripeAgents).toContain('market');
		expect(stripeAgents).not.toContain('legal');

		// "market sector" contains "arr" (no, "market" doesn't), "sec" and "cto" inside "sector" — must NOT trigger legal or management
		const sectorAgents = selectAgentsByPrompt('Analyze the market sector growth and engineering platform');
		expect(sectorAgents).toContain('market');
		expect(sectorAgents).toContain('operational');
		expect(sectorAgents).not.toContain('legal');
		expect(sectorAgents).not.toContain('management');
	});

	it('matches exact domain keywords and always returns at least 2 agents', () => {
		const legalAgents = selectAgentsByPrompt('Review IP patents and SEC compliance');
		expect(legalAgents).toContain('legal');
		expect(legalAgents.length).toBeGreaterThanOrEqual(2);

		const genericAgents = selectAgentsByPrompt('Evaluate Acme Corp');
		expect(genericAgents).toHaveLength(2);
	});

	it('derives clean titles from first line and truncates past 80 chars', () => {
		expect(deriveTitle('Line one\nLine two')).toBe('Line one');
		const longPrompt = 'A'.repeat(100);
		const title = deriveTitle(longPrompt);
		expect(title).toHaveLength(80);
		expect(title.endsWith('...')).toBe(true);
	});
});

describe('HTTP routes', () => {
	it('GET /api/health returns 200 ok with ISO timestamp', async () => {
		const { deps } = createMockDeps();
		const app = createApp(deps);

		const res = await app.request('/api/health');
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.status).toBe('ok');
		expect(typeof body.timestamp).toBe('string');
	});

	it('app.onError returns clean 500 JSON on unhandled exceptions', async () => {
		const { deps, taskRegistry } = createMockDeps();
		vi.mocked(taskRegistry.getAllSummaries).mockRejectedValue(new Error('DB exploded'));
		const app = createApp(deps);

		const res = await app.request('/api/tasks');
		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ error: 'Internal server error' });
	});

	it('tightens CORS in production when CORS_ORIGIN is unset or empty while permitting same-origin requests and SSE', async () => {
		const { deps } = createMockDeps();
		const prodApp = createApp(deps, { nodeEnv: 'production', corsOrigin: '' });
		const prodRes = await prodApp.request('/api/health', {
			headers: { Origin: 'https://evil.example.com' },
		});
		expect(prodRes.headers.get('access-control-allow-origin')).toBeNull();

		// Same-origin POST requests carry an Origin header behind nginx; CORS middleware must still serve them
		const postRes = await prodApp.request('/api/tasks', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
			body: JSON.stringify({ prompt: 'Evaluate Stripe revenue and market growth' }),
		});
		expect(postRes.status).toBe(201);
		expect(postRes.headers.get('access-control-allow-origin')).toBeNull();

		// Same-origin global SSE works cleanly in production mode with CORS_ORIGIN=""
		const sseRes = await prodApp.request('/api/events');
		expect(sseRes.status).toBe(200);
		expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
		const reader = sseRes.body?.getReader();
		expect(reader).toBeDefined();
		const firstChunk = await reader?.read();
		expect(new TextDecoder().decode(firstChunk?.value)).toContain('event: tasks');
		await reader?.cancel();

		const devApp = createApp(deps, { nodeEnv: 'development' });
		const devRes = await devApp.request('/api/health', {
			headers: { Origin: 'http://localhost:5173' },
		});
		expect(devRes.headers.get('access-control-allow-origin')).toBe('*');
	});

	it('returns JSON 404 for unknown /api/* paths even when serveFrontend is enabled', async () => {
		const { deps } = createMockDeps();
		const app = createApp(deps, { nodeEnv: 'production', serveFrontend: true });

		const res = await app.request('/api/does-not-exist');
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: 'Not found' });
	});

	it('applies baseline security headers and Cache-Control: no-store across 200, 404, and 500 API responses', async () => {
		const assertBaselineHeaders = (res: Response) => {
			expect(res.headers.get('x-content-type-options')).toBe('nosniff');
			expect(res.headers.get('x-frame-options')).toBe('DENY');
			expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
			expect(res.headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=()');
			expect(res.headers.get('cache-control')).toBe('no-store');
		};

		const { deps, taskRegistry } = createMockDeps();
		const app = createApp(deps);

		const okRes = await app.request('/api/health');
		expect(okRes.status).toBe(200);
		assertBaselineHeaders(okRes);

		const notFoundRes = await app.request('/api/unknown-route');
		expect(notFoundRes.status).toBe(404);
		assertBaselineHeaders(notFoundRes);

		vi.mocked(taskRegistry.getAllSummaries).mockRejectedValueOnce(new Error('DB failure'));
		const errRes = await app.request('/api/tasks');
		expect(errRes.status).toBe(500);
		assertBaselineHeaders(errRes);
	});

	it('returns 413 Payload too large for oversized JSON bodies (>64KB) on POST /api/tasks and POST /api/tasks/:id/followup', async () => {
		const { deps, pool, taskQueue, taskRegistry } = createMockDeps();
		const app = createApp(deps);

		const oversizedTasksBody = JSON.stringify({ prompt: 'a'.repeat(70_000) });
		const taskRes = await app.request('/api/tasks', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: oversizedTasksBody,
		});
		expect(taskRes.status).toBe(413);
		expect(await taskRes.json()).toEqual({ error: 'Payload too large' });
		expect(taskRes.headers.get('x-content-type-options')).toBe('nosniff');
		expect(taskRes.headers.get('cache-control')).toBe('no-store');
		expect(pool.query).not.toHaveBeenCalled();
		expect(taskQueue.publish).not.toHaveBeenCalled();

		const oversizedFollowupBody = JSON.stringify({ question: 'q'.repeat(70_000) });
		const followupRes = await app.request('/api/tasks/task-1/followup', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'Content-Length': String(Buffer.byteLength(oversizedFollowupBody)),
			},
			body: oversizedFollowupBody,
		});
		expect(followupRes.status).toBe(413);
		expect(await followupRes.json()).toEqual({ error: 'Payload too large' });
		expect(taskRegistry.getManifestEntry).not.toHaveBeenCalled();
	});

	it('restricts SPA fallback to GET and sets HTML CSP and Cache-Control: no-cache when serveFrontend is true', async () => {
		const distDir = mkdtempSync(join(tmpdir(), 'insight-swarm-spa-'));
		try {
			writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>SPA</body></html>');
			const { deps } = createMockDeps();
			const app = createApp(deps, {
				nodeEnv: 'production',
				serveFrontend: true,
				frontendDistDir: distDir,
			});

			const postRes = await app.request('/unknown-spa-route', { method: 'POST' });
			expect(postRes.status).toBe(404);
			expect(postRes.headers.get('content-type') ?? '').not.toContain('text/html');
			expect(postRes.headers.get('x-frame-options')).toBe('DENY');

			const postRootRes = await app.request('/', { method: 'POST' });
			expect(postRootRes.status).toBe(404);

			const getSpaRes = await app.request('/unknown-spa-route');
			expect(getSpaRes.status).toBe(200);
			expect(getSpaRes.headers.get('content-type')).toContain('text/html');
			expect(getSpaRes.headers.get('cache-control')).toBe('no-cache');
			expect(getSpaRes.headers.get('content-security-policy')).toContain("default-src 'self'");
			expect(getSpaRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
			expect(await getSpaRes.text()).toContain('SPA');
		} finally {
			rmSync(distDir, { recursive: true, force: true });
		}
	});

	describe('Entity ID path-param validation', () => {
		it('accepts valid UUIDs, slugs, and boundary lengths while rejecting invalid IDs', () => {
			expect(isValidEntityId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
			expect(isValidEntityId('task_1-demo')).toBe(true);
			expect(isValidEntityId('a')).toBe(true);
			expect(isValidEntityId('a'.repeat(128))).toBe(true);

			expect(isValidEntityId('')).toBe(false);
			expect(isValidEntityId('a'.repeat(129))).toBe(false);
			expect(isValidEntityId('-leading-dash')).toBe(false);
			expect(isValidEntityId('foo\0bar')).toBe(false);
			expect(isValidEntityId('foo\nbar')).toBe(false);
			expect(isValidEntityId('foo/bar')).toBe(false);
			expect(isValidEntityId('../etc')).toBe(false);
		});

		it('rejects invalid :id and :thesisId with 400 before querying Postgres or taskRegistry', async () => {
			const { deps, pool, taskRegistry, container } = createMockDeps();
			const app = createApp(deps);

			const invalidIds = ['task%00null', 'task%0actrl', 'a'.repeat(129), '..%2fsecret', 'bad.dot', '-leading'];

			for (const badId of invalidIds) {
				const endpoints: Array<{ path: string; method?: string; body?: string }> = [
					{ path: `/api/tasks/${badId}` },
					{ path: `/api/tasks/${badId}/cancel`, method: 'POST' },
					{ path: `/api/tasks/${badId}/summary` },
					{ path: `/api/tasks/${badId}/summary`, method: 'POST' },
					{ path: `/api/tasks/${badId}/followup`, method: 'POST', body: JSON.stringify({ question: 'Risks?' }) },
					{ path: `/api/tasks/${badId}/events` },
					{ path: `/api/tasks/${badId}/theses/th-1` },
				];

				for (const ep of endpoints) {
					const res = await app.request(ep.path, {
						method: ep.method ?? 'GET',
						headers: ep.body ? { 'Content-Type': 'application/json' } : undefined,
						body: ep.body,
					});
					expect(res.status, `${ep.method ?? 'GET'} ${ep.path}`).toBe(400);
					expect(await res.json()).toEqual({ error: 'Invalid task ID' });
				}

				const thesisRes = await app.request(`/api/tasks/valid-task-1/theses/${badId}`);
				expect(thesisRes.status, `GET /api/tasks/valid-task-1/theses/${badId}`).toBe(400);
				expect(await thesisRes.json()).toEqual({ error: 'Invalid thesis ID' });
			}

			expect(taskRegistry.get).not.toHaveBeenCalled();
			expect(taskRegistry.getManifestEntry).not.toHaveBeenCalled();
			expect(pool.query).not.toHaveBeenCalled();
			expect(container.openKnowledgeGraph).not.toHaveBeenCalled();
		});
	});

	describe('POST /api/tasks', () => {
		it('rejects invalid JSON and Zod validation errors with 400', async () => {
			const { deps } = createMockDeps();
			const app = createApp(deps);

			const badJson = await app.request('/api/tasks', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: '{invalid',
			});
			expect(badJson.status).toBe(400);

			const emptyPrompt = await app.request('/api/tasks', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ prompt: '   ' }),
			});
			expect(emptyPrompt.status).toBe(400);

			const badCustomColor = await app.request('/api/tasks', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					prompt: 'Analyze Acme',
					selectedAgents: ['financial'],
					customAgents: [
						{ id: 'esg', label: 'ESG', perspective: 'ESG', color: 'not-a-hex', description: 'ESG analyst' },
					],
				}),
			});
			expect(badCustomColor.status).toBe(400);
		});

		it('deduplicates selectedAgents before enforcing minimum of 2 agents', async () => {
			const { deps } = createMockDeps();
			const app = createApp(deps);

			const res = await app.request('/api/tasks', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ prompt: 'Analyze Acme', selectedAgents: ['financial', 'financial'] }),
			});
			expect(res.status).toBe(400);
			const body = await res.json();
			expect(body.error).toContain('At least 2 agents');
		});

		it('respects explicit selectedAgents: [] when customAgents.length >= 2 without auto-injecting built-ins', async () => {
			const { deps, taskQueue } = createMockDeps();
			const app = createApp(deps);

			const res = await app.request('/api/tasks', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					prompt: 'Evaluate sustainability and cybersecurity posture',
					selectedAgents: [],
					customAgents: [
						{ id: 'esg', label: 'ESG', perspective: 'Carbon & governance', color: '#10b981', description: 'ESG risk' },
						{
							id: 'cyber',
							label: 'Cyber',
							perspective: 'AppSec & breaches',
							color: '#6366f1',
							description: 'Security',
						},
					],
				}),
			});

			expect(res.status).toBe(201);
			const body = await res.json();
			expect(body.selectedAgents).toEqual(['agent_esg', 'agent_cyber']);
			expect(taskQueue.publish).toHaveBeenCalledWith(
				expect.objectContaining({
					selectedAgents: [],
					customAgents: expect.arrayContaining([
						expect.objectContaining({ id: 'agent_esg' }),
						expect.objectContaining({ id: 'agent_cyber' }),
					]),
				}),
			);
		});

		it('commits the task row before publishing and marks failed on publish error', async () => {
			const { deps, pool, taskQueue, taskRegistry } = createMockDeps();
			const callOrder: string[] = [];
			vi.mocked(pool.query).mockImplementation(async (sql: unknown) => {
				callOrder.push(String(sql).includes('INSERT INTO tasks') ? 'insert' : 'update');
				return { rows: [], rowCount: 1 } as never;
			});
			vi.mocked(taskQueue.publish).mockImplementation(async () => {
				callOrder.push('publish');
			});

			const app = createApp(deps);
			const okRes = await app.request('/api/tasks', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ prompt: 'Evaluate Stripe revenue and market growth' }),
			});
			expect(okRes.status).toBe(201);
			expect(callOrder).toEqual(['insert', 'publish']);

			// Publish failure after insert marks the queued task failed and returns 503
			callOrder.length = 0;
			vi.mocked(taskQueue.publish).mockRejectedValueOnce(new Error('broker down'));
			const failRes = await app.request('/api/tasks', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ prompt: 'Evaluate Stripe revenue and market growth' }),
			});
			expect(failRes.status).toBe(503);
			expect(callOrder).toEqual(['insert', 'update']);
			expect(pool.query).toHaveBeenCalledWith(expect.stringContaining(`status = 'failed'`), [expect.any(String)]);
			expect(taskRegistry.notifyChange).toHaveBeenCalled();
		});
	});

	describe('POST /api/tasks/:id/cancel', () => {
		it('updates queued task status to cancelled (not failed)', async () => {
			const { deps, pool, taskRegistry } = createMockDeps();
			const manifest: TaskSummary = {
				taskId: 'task-q1',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'market'],
				status: 'queued',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: null,
			};
			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue(manifest);
			const app = createApp(deps);

			const res = await app.request('/api/tasks/task-q1/cancel', { method: 'POST' });
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ cancelled: 'task-q1' });
			expect(pool.query).toHaveBeenCalledWith(expect.stringContaining(`status = 'cancelled'`), ['task-q1']);
			expect(pool.query).not.toHaveBeenCalledWith(expect.stringContaining(`status = 'failed'`), expect.anything());
		});

		it('cancels a running task in DB during the startup window before taskRegistry.add()', async () => {
			const { deps, pool, taskRegistry } = createMockDeps();
			const manifest: TaskSummary = {
				taskId: 'task-starting',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'market'],
				status: 'running',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: null,
			};
			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue(manifest);
			vi.mocked(taskRegistry.get).mockReturnValue(undefined);
			const app = createApp(deps);

			const res = await app.request('/api/tasks/task-starting/cancel', { method: 'POST' });
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ cancelled: 'task-starting' });
			expect(pool.query).toHaveBeenCalledWith(expect.stringContaining(`status IN ('queued', 'running')`), [
				'task-starting',
			]);
		});

		it('returns 200 idempotently when task is already cancelled', async () => {
			const { deps, taskRegistry } = createMockDeps();
			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue({
				taskId: 'task-already-cancelled',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'market'],
				status: 'cancelled',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: '2026-01-01T00:01:00Z',
			});
			const app = createApp(deps);

			const res = await app.request('/api/tasks/task-already-cancelled/cancel', { method: 'POST' });
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ cancelled: 'task-already-cancelled' });
		});
	});

	describe('GET /api/tasks/:id', () => {
		it('returns selectedAgents, omits null agentMeta, and uses clean default roundState', async () => {
			const { deps, taskRegistry, container } = createMockDeps();
			const manifest: TaskSummary = {
				taskId: 'task-q2',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'legal'],
				status: 'queued',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: null,
			};
			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue(manifest);
			vi.mocked(taskRegistry.getAgentMeta).mockResolvedValue(null);
			const app = createApp(deps);

			const res = await app.request('/api/tasks/task-q2');
			expect(res.status).toBe(200);
			const body = await res.json();
			expect(container.openKnowledgeGraph).toHaveBeenCalledWith('task-q2');
			expect(body.selectedAgents).toEqual(['financial', 'legal']);
			expect(body.agentMeta).toBeUndefined();
			expect('agentMeta' in body).toBe(false);
			expect(body.roundState).toMatchObject({
				round_number: 1,
				round_phase: 'active',
				agents_ready: [],
			});
		});
	});

	describe('GET /api/tasks/:id/theses/:thesisId', () => {
		it('returns 404 for unknown task or unknown thesis', async () => {
			const { deps, taskRegistry, container } = createMockDeps();
			const app = createApp(deps);

			const missingTask = await app.request('/api/tasks/missing/theses/th-1');
			expect(missingTask.status).toBe(404);
			expect(await missingTask.json()).toEqual({ error: 'Task not found' });

			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue({
				taskId: 'task-th',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'legal'],
				status: 'completed',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: '2026-01-01T00:10:00Z',
			});
			const mockDb = {
				getThesis: vi.fn().mockResolvedValue(null),
			} as unknown as KnowledgeGraphDB;
			vi.mocked(container.openKnowledgeGraph).mockReturnValue(mockDb);

			const missingThesis = await app.request('/api/tasks/task-th/theses/th-missing');
			expect(missingThesis.status).toBe(404);
			expect(await missingThesis.json()).toEqual({ error: 'Thesis not found' });
		});

		it('returns full thesis backtracking detail with reaction chains and emergence score', async () => {
			const { deps, taskRegistry, container } = createMockDeps();
			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue({
				taskId: 'task-th-ok',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'legal'],
				status: 'completed',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: '2026-01-01T00:10:00Z',
			});

			const f1: Finding = {
				id: 'f-1',
				agent_id: 'financial',
				round: 1,
				category: 'revenue',
				title: 'ARR doubled',
				description: 'ARR reached $1B',
				confidence: 0.9,
				tags: ['revenue'],
				references: [],
				parent_finding_id: null,
				created_at: '2026-01-01T00:00:00Z',
			};
			const f2: Finding = {
				id: 'f-2',
				agent_id: 'legal',
				round: 2,
				category: 'regulatory',
				title: 'Antitrust review',
				description: 'Pending FTC inquiry',
				confidence: 0.8,
				tags: ['regulatory'],
				references: [],
				parent_finding_id: 'f-1',
				created_at: '2026-01-01T00:02:00Z',
			};
			const conn: Connection = {
				id: 'c-1',
				from_finding_id: 'f-1',
				to_finding_id: 'f-2',
				relationship: 'contradicts',
				strength: 0.85,
				reasoning: 'Growth tempered by FTC review',
				created_by: 'legal',
				round: 2,
				created_at: '2026-01-01T00:03:00Z',
			};
			const thesis: InvestmentThesis = {
				id: 'th-1',
				title: 'Conditional buy',
				thesis: 'Strong growth offset by regulatory risk.',
				evidence: [
					{ finding_id: 'f-1', reasoning: 'Primary growth anchor', relevance: 'primary' },
					{ finding_id: 'f-2', reasoning: 'Key legal counterweight', relevance: 'supporting' },
				],
				connections_used: ['c-1'],
				confidence: 0.82,
				market_size: '$100B',
				timing: '12 months',
				risks: ['FTC block'],
				votes: [{ agent_id: 'legal', vote: 'challenge', reasoning: 'High exposure' }],
				status: 'proposed',
				created_by: 'financial',
				created_at: '2026-01-01T00:05:00Z',
			};

			const mockDb = {
				getThesis: vi.fn().mockResolvedValue(thesis),
				queryFindingsByIds: vi.fn().mockResolvedValue([f1, f2]),
				queryConnectionsByIds: vi.fn().mockResolvedValue([conn]),
				getReactionChains: vi.fn().mockResolvedValue(
					new Map<string, Finding[]>([
						['f-1', []],
						['f-2', [f1]],
					]),
				),
				getConnectionsForFindings: vi.fn().mockResolvedValue([conn]),
			} as unknown as KnowledgeGraphDB;
			vi.mocked(container.openKnowledgeGraph).mockReturnValue(mockDb);

			const app = createApp(deps);
			const res = await app.request('/api/tasks/task-th-ok/theses/th-1');
			expect(res.status).toBe(200);
			const body = await res.json();
			expect(body).toEqual({
				thesis,
				evidenceFindings: [f1, f2],
				connectionsUsed: [conn],
				reactionChains: { 'f-2': [f1] },
				allRelevantConnections: [conn],
				emergence_score: 2,
			});
		});
	});

	describe('GET and POST /api/tasks/:id/summary', () => {
		const savedSummary = {
			headline: 'Conditional buy pending margin proof',
			overview: 'Growth is strong while regulatory risks remain open.',
		} as unknown as StructuredSummary;

		it('GET /api/tasks/:id/summary returns 404 when task or summary is missing and 200 when saved', async () => {
			const { deps, taskRegistry, container } = createMockDeps();
			const app = createApp(deps);

			const noTask = await app.request('/api/tasks/missing/summary');
			expect(noTask.status).toBe(404);
			expect(await noTask.json()).toEqual({ status: 'not_generated' });

			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue({
				taskId: 'task-sum-1',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'legal'],
				status: 'completed',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: '2026-01-01T00:10:00Z',
			});
			const mockDb = {
				getSavedSummary: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(savedSummary),
			} as unknown as KnowledgeGraphDB;
			vi.mocked(container.openKnowledgeGraph).mockReturnValue(mockDb);

			const notGenerated = await app.request('/api/tasks/task-sum-1/summary');
			expect(notGenerated.status).toBe(404);
			expect(await notGenerated.json()).toEqual({ status: 'not_generated' });

			const found = await app.request('/api/tasks/task-sum-1/summary');
			expect(found.status).toBe(200);
			expect(await found.json()).toEqual({ summary: savedSummary });
		});

		it('POST /api/tasks/:id/summary returns 404 for unknown task, 200 for cached summary, and 400 while running', async () => {
			const { deps, taskRegistry, container } = createMockDeps();
			const app = createApp(deps);

			const missing = await app.request('/api/tasks/missing/summary', { method: 'POST' });
			expect(missing.status).toBe(404);
			expect(await missing.json()).toEqual({ error: 'Task not found' });

			const runningManifest: TaskSummary = {
				taskId: 'task-sum-2',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'legal'],
				status: 'running',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: null,
			};
			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue(runningManifest);
			const mockDb = {
				getSavedSummary: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(savedSummary),
			} as unknown as KnowledgeGraphDB;
			vi.mocked(container.openKnowledgeGraph).mockReturnValue(mockDb);

			const stillRunning = await app.request('/api/tasks/task-sum-2/summary', { method: 'POST' });
			expect(stillRunning.status).toBe(400);
			expect(await stillRunning.json()).toEqual({ error: 'Task still running' });

			const cached = await app.request('/api/tasks/task-sum-2/summary', { method: 'POST' });
			expect(cached.status).toBe(200);
			expect(await cached.json()).toEqual({ summary: savedSummary });
		});
	});

	describe('POST /api/tasks/:id/followup', () => {
		it('validates body with Zod and rejects invalid JSON, empty, or overlong questions with 400', async () => {
			const { deps } = createMockDeps();
			const app = createApp(deps);

			const badJson = await app.request('/api/tasks/t-1/followup', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: 'not-json',
			});
			expect(badJson.status).toBe(400);

			const emptyQ = await app.request('/api/tasks/t-1/followup', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ question: '   ' }),
			});
			expect(emptyQ.status).toBe(400);

			const tooLongQ = await app.request('/api/tasks/t-1/followup', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ question: 'a'.repeat(1001) }),
			});
			expect(tooLongQ.status).toBe(400);
		});

		it('returns 404 when task does not exist and 400 when task is still running', async () => {
			const { deps, taskRegistry } = createMockDeps();
			const app = createApp(deps);

			const missing = await app.request('/api/tasks/missing/followup', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ question: 'What are the key risks?' }),
			});
			expect(missing.status).toBe(404);

			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue({
				taskId: 'running-1',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'market'],
				status: 'running',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: null,
			});
			const stillRunning = await app.request('/api/tasks/running-1/followup', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ question: 'What are the key risks?' }),
			});
			expect(stillRunning.status).toBe(400);
		});
	});

	describe('GET /api/tasks/:id/events', () => {
		function makeMockTask(
			taskId: string,
			promise: Promise<unknown>,
			overrides?: {
				db?: Record<string, unknown>;
				eventBus?: Record<string, unknown>;
			},
		): SwarmTask {
			return {
				taskId,
				prompt: 'Analyze Acme',
				agents: [],
				promise,
				db: {
					getRoundState: vi.fn().mockResolvedValue({
						round_number: 1,
						round_phase: 'active',
						agents_ready: [],
						started_at: '2026-01-01T00:00:00Z',
					}),
					getAgentStatuses: vi.fn().mockResolvedValue([]),
					queryFindings: vi.fn().mockResolvedValue([]),
					getConnections: vi.fn().mockResolvedValue([]),
					getTheses: vi.fn().mockResolvedValue([]),
					getRecentActivity: vi.fn().mockResolvedValue([]),
					getCounts: vi.fn().mockResolvedValue({ findings: 0, connections: 0, theses: 0 }),
					...overrides?.db,
				},
				eventBus: {
					isClosed: false,
					on: vi.fn(),
					off: vi.fn(),
					emit: vi.fn(),
					close: vi.fn(),
					...overrides?.eventBus,
				},
			} as unknown as SwarmTask;
		}

		it('emits task:cancelled rather than task:failed or task:completed when a live task settles after cancellation', async () => {
			const { deps, taskRegistry } = createMockDeps();
			let resolveTask!: () => void;
			const taskPromise = new Promise<void>((resolve) => {
				resolveTask = resolve;
			});

			const mockTask = makeMockTask('task-cancel-sse', taskPromise);
			vi.mocked(taskRegistry.get).mockReturnValue(mockTask);
			const runningManifest: TaskSummary = {
				taskId: 'task-cancel-sse',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'legal'],
				status: 'running',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: null,
			};
			const cancelledManifest: TaskSummary = { ...runningManifest, status: 'cancelled' };
			// 1st call (sendSnapshot) sees 'running'; 2nd call (post-settlement) sees 'cancelled'
			vi.mocked(taskRegistry.getManifestEntry)
				.mockResolvedValueOnce(runningManifest)
				.mockResolvedValueOnce(cancelledManifest);

			const app = createApp(deps);
			const res = await app.request('/api/tasks/task-cancel-sse/events');
			expect(res.status).toBe(200);

			resolveTask();
			const body = await res.text();
			expect(body).toContain('event: task:cancelled');
			expect(body).not.toContain('event: task:failed');
			expect(body).not.toContain('event: task:completed');
		});

		it('emits task:cancelled immediately when a live handle is already cancelled at snapshot time', async () => {
			const { deps, taskRegistry } = createMockDeps();
			const mockTask = makeMockTask('task-already-cancelled-sse', new Promise(() => {}));
			vi.mocked(taskRegistry.get).mockReturnValue(mockTask);
			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue({
				taskId: 'task-already-cancelled-sse',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'legal'],
				status: 'cancelled',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: '2026-01-01T00:01:00Z',
			});

			const app = createApp(deps);
			const res = await app.request('/api/tasks/task-already-cancelled-sse/events');
			expect(res.status).toBe(200);
			const body = await res.text();
			expect(body).toContain('event: snapshot');
			expect(body).toContain('event: task:cancelled');
			expect(body).not.toContain('event: task:failed');
		});

		it('subscribes to eventBus before sending snapshot and flushes buffered events in order', async () => {
			const { deps, taskRegistry } = createMockDeps();
			let resolveTask!: () => void;
			const taskPromise = new Promise<void>((resolve) => {
				resolveTask = resolve;
			});

			const listeners = new Map<string, (data: unknown) => void>();
			let resolveSnapshotFindings!: (rows: unknown[]) => void;
			const snapshotFindingsPromise = new Promise<unknown[]>((resolve) => {
				resolveSnapshotFindings = resolve;
			});

			const mockTask = makeMockTask('task-buffer-sse', taskPromise, {
				db: {
					queryFindings: vi.fn().mockReturnValue(snapshotFindingsPromise),
				},
				eventBus: {
					on: vi.fn((event: string, handler: (data: unknown) => void) => {
						listeners.set(event, handler);
					}),
				},
			});

			vi.mocked(taskRegistry.get).mockReturnValue(mockTask);
			const runningManifest: TaskSummary = {
				taskId: 'task-buffer-sse',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'legal'],
				status: 'running',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: null,
			};
			vi.mocked(taskRegistry.getManifestEntry)
				.mockResolvedValueOnce(runningManifest)
				.mockResolvedValueOnce({ ...runningManifest, status: 'completed' });

			const app = createApp(deps);
			const res = await app.request('/api/tasks/task-buffer-sse/events');
			expect(res.status).toBe(200);

			// Wait a tick for streamSSE callback to run up to sendSnapshot()
			await Promise.resolve();
			await Promise.resolve();

			// Subscriptions MUST already be registered while snapshot is still loading
			expect(listeners.has('activity:logged')).toBe(true);

			// Emit event WHILE snapshot query is still pending
			listeners.get('activity:logged')?.({
				agent_id: 'financial',
				round: 1,
				action: 'write_finding',
				summary: 'Buffered during snapshot',
				created_at: '2026-01-01T00:00:01Z',
			});

			// Now finish snapshot and task
			resolveSnapshotFindings([]);
			await Promise.resolve();
			await Promise.resolve();
			resolveTask();

			const body = await res.text();
			const snapshotIdx = body.indexOf('event: snapshot');
			const bufferedIdx = body.indexOf('event: activity:logged');
			const completedIdx = body.indexOf('event: task:completed');
			expect(snapshotIdx).toBeGreaterThanOrEqual(0);
			expect(bufferedIdx).toBeGreaterThan(snapshotIdx);
			expect(body).toContain('Buffered during snapshot');
			expect(completedIdx).toBeGreaterThan(bufferedIdx);
		});

		it('falls back to polling when eventBus closes mid-stream while the task is still running', async () => {
			vi.useFakeTimers();
			try {
				const { deps, taskRegistry } = createMockDeps();
				let resolveTask!: () => void;
				const taskPromise = new Promise<void>((resolve) => {
					resolveTask = resolve;
				});

				let closeCb: (() => void) | undefined;
				const getCounts = vi.fn().mockResolvedValue({ findings: 3, connections: 1, theses: 0 });
				const eventBus = {
					isClosed: false,
					on: vi.fn(),
					off: vi.fn(),
					emit: vi.fn(),
					close: vi.fn(),
					onClose: vi.fn((cb: () => void) => {
						closeCb = cb;
						return () => {
							closeCb = undefined;
						};
					}),
				};

				const mockTask = makeMockTask('task-fallback-sse', taskPromise, {
					db: { getCounts },
					eventBus,
				});
				vi.mocked(taskRegistry.get).mockReturnValue(mockTask);
				const runningManifest: TaskSummary = {
					taskId: 'task-fallback-sse',
					prompt: 'Analyze Acme',
					title: 'Analyze Acme',
					selectedAgents: ['financial', 'legal'],
					status: 'running',
					startedAt: '2026-01-01T00:00:00Z',
					completedAt: null,
				};
				vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue(runningManifest);

				const app = createApp(deps);
				const res = await app.request('/api/tasks/task-fallback-sse/events');
				expect(res.status).toBe(200);
				const textPromise = res.text();

				// Flush initial snapshot & subscriptions
				await vi.advanceTimersByTimeAsync(10);

				// Simulate RabbitMQ event bus closing mid-stream
				eventBus.isClosed = true;
				closeCb?.();

				// Advance 2s so polling fallback ticks and sends a change-detected snapshot
				await vi.advanceTimersByTimeAsync(2_100);
				expect(getCounts).toHaveBeenCalled();

				// Complete the task cleanly
				vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue({ ...runningManifest, status: 'completed' });
				resolveTask();
				await vi.advanceTimersByTimeAsync(10);

				const body = await textPromise;
				const snapshotCount = body.match(/event: snapshot/g)?.length ?? 0;
				expect(snapshotCount).toBeGreaterThanOrEqual(2);
				expect(body).toContain('event: task:completed');
			} finally {
				vi.useRealTimers();
			}
		});

		it('sets X-Accel-Buffering: no and streams queued tasks through transition into live execution', async () => {
			vi.useFakeTimers();
			try {
				const { deps, taskRegistry } = createMockDeps();
				let resolveTask!: () => void;
				const taskPromise = new Promise<void>((resolve) => {
					resolveTask = resolve;
				});

				const queuedManifest: TaskSummary = {
					taskId: 'task-queued-sse',
					prompt: 'Analyze Acme',
					title: 'Analyze Acme',
					selectedAgents: ['financial', 'market'],
					status: 'queued',
					startedAt: '2026-01-01T00:00:00Z',
					completedAt: null,
				};
				vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue(queuedManifest);
				vi.mocked(taskRegistry.get).mockReturnValue(undefined);

				const app = createApp(deps);
				const res = await app.request('/api/tasks/task-queued-sse/events');
				expect(res.status).toBe(200);
				expect(res.headers.get('x-accel-buffering')).toBe('no');
				expect(res.headers.get('cache-control')).toBe('no-cache');
				const textPromise = res.text();

				// Flush initial task:queued event
				await vi.advanceTimersByTimeAsync(10);

				// Simulate worker picking up the queued task before the first 5s poll tick
				const liveTask = makeMockTask('task-queued-sse', taskPromise);
				vi.mocked(taskRegistry.get).mockReturnValue(liveTask);
				vi.mocked(taskRegistry.getManifestEntry)
					.mockResolvedValueOnce({ ...queuedManifest, status: 'running' })
					.mockResolvedValueOnce({ ...queuedManifest, status: 'completed' });

				await vi.advanceTimersByTimeAsync(5_100);
				resolveTask();
				await vi.advanceTimersByTimeAsync(10);

				const body = await textPromise;
				expect(body).toContain('event: task:queued');
				expect(body).toContain('event: snapshot');
				expect(body).toContain('event: task:completed');
			} finally {
				vi.useRealTimers();
			}
		});

		it('enforces concurrent SSE connection cap (503) and frees slots on client disconnect', async () => {
			const { deps, taskRegistry } = createMockDeps();
			const mockTask = makeMockTask('task-cap-sse', new Promise(() => {}));
			vi.mocked(taskRegistry.get).mockReturnValue(mockTask);
			vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue({
				taskId: 'task-cap-sse',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'market'],
				status: 'running',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: null,
			});

			const app = createApp(deps, { maxTaskSSEConnections: 2 });

			const res1 = await app.request('/api/tasks/task-cap-sse/events');
			expect(res1.status).toBe(200);
			expect(res1.headers.get('x-accel-buffering')).toBe('no');
			const reader1 = res1.body?.getReader();
			expect(new TextDecoder().decode((await reader1?.read())?.value)).toContain('event: snapshot');

			const res2 = await app.request('/api/tasks/task-cap-sse/events');
			expect(res2.status).toBe(200);
			const reader2 = res2.body?.getReader();
			expect(new TextDecoder().decode((await reader2?.read())?.value)).toContain('event: snapshot');

			const res3 = await app.request('/api/tasks/task-cap-sse/events');
			expect(res3.status).toBe(503);
			expect(await res3.json()).toEqual({ error: 'Too many active event streams' });

			// Disconnecting one client frees a slot immediately
			await reader1?.cancel();

			const res4 = await app.request('/api/tasks/task-cap-sse/events');
			expect(res4.status).toBe(200);
			const reader4 = res4.body?.getReader();
			expect(new TextDecoder().decode((await reader4?.read())?.value)).toContain('event: snapshot');

			await reader2?.cancel();
			await reader4?.cancel();
		});

		it('recovers from transient polling sendSnapshot errors without dropping the stream', async () => {
			vi.useFakeTimers();
			try {
				const { deps, taskRegistry, logger } = createMockDeps();
				let resolveTask!: () => void;
				const taskPromise = new Promise<void>((resolve) => {
					resolveTask = resolve;
				});

				const getCounts = vi.fn().mockResolvedValue({ findings: 2, connections: 1, theses: 0 });
				const queryFindings = vi
					.fn()
					.mockResolvedValueOnce([]) // initial snapshot
					.mockRejectedValueOnce(new Error('transient DB timeout')) // poll tick 1 fails
					.mockResolvedValue([{ id: 'f-recovered' }]); // poll tick 2 & final snapshot recover

				const mockTask = makeMockTask('task-poll-recover', taskPromise, {
					db: { getCounts, queryFindings },
					eventBus: { isClosed: true },
				});
				vi.mocked(taskRegistry.get).mockReturnValue(mockTask);
				const runningManifest: TaskSummary = {
					taskId: 'task-poll-recover',
					prompt: 'Analyze Acme',
					title: 'Analyze Acme',
					selectedAgents: ['financial', 'market'],
					status: 'running',
					startedAt: '2026-01-01T00:00:00Z',
					completedAt: null,
				};
				vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue(runningManifest);

				const app = createApp(deps);
				const res = await app.request('/api/tasks/task-poll-recover/events');
				expect(res.status).toBe(200);
				const textPromise = res.text();

				// Initial snapshot
				await vi.advanceTimersByTimeAsync(10);

				// Poll tick 1 (2s): sendSnapshot fails transiently; lastHash must not advance
				await vi.advanceTimersByTimeAsync(2_100);
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to load task snapshot for SSE',
					expect.objectContaining({ taskId: 'task-poll-recover' }),
				);

				// Poll tick 2 (4s): same counts retry sendSnapshot and succeed
				await vi.advanceTimersByTimeAsync(2_100);

				// Complete task cleanly
				vi.mocked(taskRegistry.getManifestEntry).mockResolvedValue({ ...runningManifest, status: 'completed' });
				resolveTask();
				await vi.advanceTimersByTimeAsync(10);

				const body = await textPromise;
				expect(body).toContain('f-recovered');
				expect(body).toContain('event: task:completed');
			} finally {
				vi.useRealTimers();
			}
		});

		it('caps bufferedEvents on overflow during snapshot load and triggers a snapshot resync', async () => {
			const { deps, taskRegistry, logger } = createMockDeps();
			let resolveTask!: () => void;
			const taskPromise = new Promise<void>((resolve) => {
				resolveTask = resolve;
			});

			const listeners = new Map<string, (data: unknown) => void>();
			let resolveFirstSnapshot!: (rows: unknown[]) => void;
			const firstSnapshotPromise = new Promise<unknown[]>((resolve) => {
				resolveFirstSnapshot = resolve;
			});

			const queryFindings = vi
				.fn()
				.mockReturnValueOnce(firstSnapshotPromise)
				.mockResolvedValueOnce([{ id: 'f-resynced' }]);

			const mockTask = makeMockTask('task-buffer-overflow', taskPromise, {
				db: { queryFindings },
				eventBus: {
					on: vi.fn((event: string, handler: (data: unknown) => void) => {
						listeners.set(event, handler);
					}),
				},
			});
			vi.mocked(taskRegistry.get).mockReturnValue(mockTask);
			const runningManifest: TaskSummary = {
				taskId: 'task-buffer-overflow',
				prompt: 'Analyze Acme',
				title: 'Analyze Acme',
				selectedAgents: ['financial', 'market'],
				status: 'running',
				startedAt: '2026-01-01T00:00:00Z',
				completedAt: null,
			};
			vi.mocked(taskRegistry.getManifestEntry)
				.mockResolvedValueOnce(runningManifest)
				.mockResolvedValueOnce(runningManifest)
				.mockResolvedValueOnce({ ...runningManifest, status: 'completed' });

			const app = createApp(deps, { maxTaskSSEBufferedEvents: 2 });
			const res = await app.request('/api/tasks/task-buffer-overflow/events');
			expect(res.status).toBe(200);

			// Wait for subscriptions to attach and snapshot #1 to start
			await Promise.resolve();
			await Promise.resolve();

			const emitActivity = listeners.get('activity:logged');
			expect(emitActivity).toBeDefined();
			for (let i = 0; i < 5; i++) {
				emitActivity?.({
					agent_id: 'financial',
					round: 1,
					action: 'write_finding',
					summary: `burst-event-${i}`,
					created_at: '2026-01-01T00:00:01Z',
				});
			}

			resolveFirstSnapshot([]);
			// Flush resync snapshot microtasks
			for (let i = 0; i < 8; i++) {
				await Promise.resolve();
			}
			resolveTask();

			const body = await res.text();
			expect(queryFindings).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenCalledWith(
				'SSE event buffer overflow during snapshot load, scheduling resync',
				expect.objectContaining({ taskId: 'task-buffer-overflow', maxBufferedEvents: 2 }),
			);
			expect(body).toContain('f-resynced');
			expect(body).not.toContain('burst-event-0');
			expect(body).toContain('event: task:completed');
		});
	});

	describe('GET /api/events', () => {
		it('coalesces getAllSummaries across multiple concurrent clients (1 DB call per change) and sets X-Accel-Buffering: no', async () => {
			const { deps, taskRegistry } = createMockDeps();
			const emitter = taskRegistry.events;

			const initialSummary: TaskSummary[] = [
				{
					taskId: 'task-init',
					prompt: 'Initial',
					title: 'Initial',
					selectedAgents: ['financial', 'market'],
					status: 'completed',
					startedAt: '2026-01-01T00:00:00Z',
					completedAt: '2026-01-01T00:05:00Z',
				},
			];
			const updatedSummary: TaskSummary[] = [
				...initialSummary,
				{
					taskId: 'task-broadcast',
					prompt: 'Updated',
					title: 'Updated',
					selectedAgents: ['financial', 'legal'],
					status: 'running',
					startedAt: '2026-01-01T00:10:00Z',
					completedAt: null,
				},
			];

			vi.mocked(taskRegistry.getAllSummaries).mockResolvedValue(initialSummary);

			const app = createApp(deps);
			const responses = await Promise.all([
				app.request('/api/events'),
				app.request('/api/events'),
				app.request('/api/events'),
			]);

			const readers = responses.map((res) => {
				expect(res.status).toBe(200);
				expect(res.headers.get('x-accel-buffering')).toBe('no');
				expect(res.headers.get('cache-control')).toBe('no-cache');
				expect(res.headers.get('x-content-type-options')).toBe('nosniff');
				const reader = res.body?.getReader();
				expect(reader).toBeDefined();
				return reader as ReadableStreamDefaultReader<Uint8Array>;
			});

			const decoder = new TextDecoder();
			for (const reader of readers) {
				const chunk = await reader.read();
				expect(decoder.decode(chunk.value)).toContain('task-init');
			}

			// Single shared listener regardless of concurrent client count
			expect(emitter.listenerCount('task:changed')).toBe(1);
			const callsBeforeBroadcast = vi.mocked(taskRegistry.getAllSummaries).mock.calls.length;

			vi.mocked(taskRegistry.getAllSummaries).mockResolvedValue(updatedSummary);
			emitter.emit('task:changed');

			for (const reader of readers) {
				const chunk = await reader.read();
				expect(decoder.decode(chunk.value)).toContain('task-broadcast');
			}

			// Exactly ONE DB query served all 3 connected clients
			expect(vi.mocked(taskRegistry.getAllSummaries).mock.calls.length - callsBeforeBroadcast).toBe(1);

			for (const reader of readers) {
				await reader.cancel();
			}
			expect(emitter.listenerCount('task:changed')).toBe(0);
		});

		it('enforces concurrent SSE connection cap (503) and releases slots on disconnect', async () => {
			const { deps } = createMockDeps();

			const app = createApp(deps, { maxGlobalSSEConnections: 2 });

			const res1 = await app.request('/api/events');
			expect(res1.status).toBe(200);
			const reader1 = res1.body?.getReader();
			await reader1?.read();

			const res2 = await app.request('/api/events');
			expect(res2.status).toBe(200);
			const reader2 = res2.body?.getReader();
			await reader2?.read();

			const res3 = await app.request('/api/events');
			expect(res3.status).toBe(503);
			expect(await res3.json()).toEqual({ error: 'Too many active event streams' });

			await reader1?.cancel();

			const res4 = await app.request('/api/events');
			expect(res4.status).toBe(200);
			const reader4 = res4.body?.getReader();
			await reader4?.read();

			await reader2?.cancel();
			await reader4?.cancel();
		});

		it('handles initial DB failure gracefully without crashing or leaking connection slots', async () => {
			const { deps, taskRegistry, logger } = createMockDeps();
			const emitter = taskRegistry.events;

			vi.mocked(taskRegistry.getAllSummaries)
				.mockRejectedValueOnce(new Error('DB temporarily unavailable'))
				.mockResolvedValueOnce([]);

			const app = createApp(deps, { maxGlobalSSEConnections: 1 });

			const failedRes = await app.request('/api/events');
			expect(failedRes.status).toBe(200);
			expect(failedRes.headers.get('x-accel-buffering')).toBe('no');
			const failedBody = await failedRes.text();
			expect(failedBody).toBe('');
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to fetch initial task summaries for global SSE',
				expect.objectContaining({ error: 'DB temporarily unavailable' }),
			);
			expect(emitter.listenerCount('task:changed')).toBe(0);

			// Connection slot was released cleanly, so a retry succeeds immediately
			const recoveredRes = await app.request('/api/events');
			expect(recoveredRes.status).toBe(200);
			const reader = recoveredRes.body?.getReader();
			const chunk = await reader?.read();
			expect(new TextDecoder().decode(chunk?.value)).toContain('event: tasks');
			await reader?.cancel();
		});
	});
});

describe('TaskRegistry', () => {
	it('bounds getAllSummaries queries with LIMIT $1 defaulting to 200', async () => {
		const pool = { query: vi.fn().mockResolvedValue({ rows: [] }) } as unknown as pg.Pool;
		const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
		const registry = new TaskRegistry(pool, logger);

		await registry.getAllSummaries();
		expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('LIMIT $1'), [200]);

		await registry.getAllSummaries(25);
		expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('LIMIT $1'), [25]);

		await registry.getAllSummaries(0);
		expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('LIMIT $1'), [200]);
	});
	it('removes settled tasks from getLiveTasks immediately while retaining get() for the SSE grace window', async () => {
		const pool = { query: vi.fn().mockResolvedValue({ rows: [] }) } as unknown as pg.Pool;
		const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
		const registry = new TaskRegistry(pool, logger);

		let resolveTask!: () => void;
		const promise = new Promise<void>((resolve) => {
			resolveTask = resolve;
		});

		const task = {
			taskId: 'task-done-1',
			prompt: 'Test',
			agents: [],
			promise,
		} as unknown as SwarmTask;

		registry.add(task);
		expect(registry.getLiveTasks()).toHaveLength(1);
		expect(registry.get('task-done-1')).toBe(task);

		resolveTask();
		await promise;
		// Flush microtask queue so .finally() runs
		await Promise.resolve();
		await Promise.resolve();

		// Must not be returned for shutdown cancellation after finishing,
		// while get() still serves the handle during the 60s SSE window.
		expect(registry.getLiveTasks()).toHaveLength(0);
		expect(registry.get('task-done-1')).toBe(task);
	});

	it('guards cleanup timer and activeTasks deletion by handle identity across task retry', async () => {
		vi.useFakeTimers();
		try {
			const pool = { query: vi.fn().mockResolvedValue({ rows: [] }) } as unknown as pg.Pool;
			const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
			const registry = new TaskRegistry(pool, logger);

			let rejectAttempt1!: (err: Error) => void;
			const attempt1 = {
				taskId: 'task-retry-1',
				prompt: 'Test',
				agents: [],
				promise: new Promise<void>((_, reject) => {
					rejectAttempt1 = reject;
				}),
			} as unknown as SwarmTask;

			const attempt2 = {
				taskId: 'task-retry-1',
				prompt: 'Test',
				agents: [],
				promise: new Promise<void>(() => {}),
			} as unknown as SwarmTask;

			registry.add(attempt1);
			rejectAttempt1(new Error('transient boom'));
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();

			// Attempt 2 starts before Attempt 1's 60s cleanup timer fires
			registry.add(attempt2);
			expect(registry.get('task-retry-1')).toBe(attempt2);
			expect(registry.getLiveTasks()).toEqual([attempt2]);

			// Advance past Attempt 1's 60s cleanup timer
			await vi.advanceTimersByTimeAsync(65_000);

			// Attempt 2 MUST still be intact in both liveHandles and activeTasks
			expect(registry.get('task-retry-1')).toBe(attempt2);
			expect(registry.getLiveTasks()).toEqual([attempt2]);
		} finally {
			vi.useRealTimers();
		}
	});
});
