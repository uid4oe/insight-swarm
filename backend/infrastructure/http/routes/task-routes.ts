// ── Task Routes ──────────────────────────────────────────────────────────────
// POST /api/tasks — queue a new swarm analysis
// GET  /api/tasks — list all tasks
// POST /api/tasks/:id/cancel — cancel a running or queued task

import { randomUUID as uuid } from 'node:crypto';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
	ALL_AGENT_IDS,
	BUILTIN_AGENT_IDS,
	type CustomAgentDefinition,
	normalizeAgentId,
} from '../../../../shared/agent-definitions.js';
import { cancelSwarmTask } from '../../../application/swarm-runner.js';
import type { RouteDeps } from '../types.js';
import { isValidEntityId } from './validation.js';

const MAX_TOTAL_AGENTS = 8;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const AGENT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,49}$/;

const customAgentSchema = z.object({
	id: z
		.string()
		.trim()
		.regex(AGENT_SLUG_RE, 'Custom agent id must be a lowercase slug (letters, numbers, _ or -, max 50 chars)'),
	label: z.string().trim().min(1, 'label is required').max(80, 'label must be at most 80 characters'),
	perspective: z
		.string()
		.trim()
		.min(1, 'perspective is required')
		.max(500, 'perspective must be at most 500 characters'),
	color: z.string().regex(HEX_COLOR_RE, 'color must be a valid 6-digit hex color (e.g. #4ade80)'),
	description: z
		.string()
		.trim()
		.min(1, 'description is required')
		.max(500, 'description must be at most 500 characters'),
});

const createTaskSchema = z.object({
	prompt: z
		.string()
		.trim()
		.min(1, 'prompt is required (max 2000 characters)')
		.max(2000, 'prompt is required (max 2000 characters)'),
	selectedAgents: z.array(z.string().trim().min(1)).max(MAX_TOTAL_AGENTS).optional(),
	customAgents: z.array(customAgentSchema).max(MAX_TOTAL_AGENTS).optional(),
});

// ── Keyword-based agent auto-selection ──────────────────────────────────
// Each agent has domain keywords. Score prompt against word-boundary patterns
// to auto-select the most relevant agents (min 2, max 5).
const AGENT_KEYWORDS: Record<string, string[]> = {
	financial: [
		'financial',
		'finance',
		'revenue',
		'profit',
		'valuation',
		'earnings',
		'eps',
		'margin',
		'cash flow',
		'burn rate',
		'capital',
		'debt',
		'equity',
		'ipo',
		'stock',
		'share price',
		'market cap',
		'p/e',
		'balance sheet',
		'income',
		'cost',
		'roi',
		'investment',
		'funding',
		'series',
		'arpu',
		'arr',
		'mrr',
		'unit economics',
		'cap table',
		'dividend',
		'fiscal',
		'budget',
		'expense',
	],
	operational: [
		'operational',
		'operations',
		'scalability',
		'technology',
		'tech stack',
		'infrastructure',
		'supply chain',
		'logistics',
		'manufacturing',
		'production',
		'efficiency',
		'process',
		'platform',
		'architecture',
		'engineering',
		'delivery',
		'capacity',
		'moat',
		'product',
		'r&d',
		'development',
	],
	legal: [
		'legal',
		'regulatory',
		'regulation',
		'compliance',
		'litigation',
		'lawsuit',
		'patent',
		'ip',
		'intellectual property',
		'privacy',
		'gdpr',
		'antitrust',
		'fda',
		'sec',
		'fcc',
		'faa',
		'license',
		'contract',
		'governance',
		'eu ai act',
		'data protection',
		'sanctions',
		'enforcement',
	],
	market: [
		'market',
		'competition',
		'competitive',
		'customer',
		'growth',
		'tam',
		'sam',
		'market share',
		'acquisition',
		'retention',
		'churn',
		'go-to-market',
		'positioning',
		'pricing',
		'demand',
		'industry',
		'sector',
		'trend',
		'adoption',
		'penetration',
		'landscape',
		'rival',
		'competitor',
	],
	management: [
		'management',
		'leadership',
		'ceo',
		'founder',
		'team',
		'culture',
		'board',
		'key-person',
		'key person',
		'executive',
		'hiring',
		'talent',
		'turnover',
		'succession',
		'governance',
		'organizational',
		'cto',
		'cfo',
	],
};

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const AGENT_KEYWORD_PATTERNS: Array<[string, RegExp[]]> = Object.entries(AGENT_KEYWORDS).map(([agentId, keywords]) => [
	agentId,
	keywords.map((kw) => new RegExp(`\\b${escapeRegex(kw)}\\b`, 'i')),
]);

const MIN_AUTO_AGENTS = 2;

export function selectAgentsByPrompt(prompt: string): string[] {
	const scores: Array<{ id: string; score: number }> = [];
	for (const [agentId, patterns] of AGENT_KEYWORD_PATTERNS) {
		let score = 0;
		for (const pattern of patterns) {
			if (pattern.test(prompt)) score++;
		}
		scores.push({ id: agentId, score });
	}

	// Sort by score descending
	scores.sort((a, b) => b.score - a.score);

	// Always include agents with score > 0
	const selected = scores.filter((s) => s.score > 0).map((s) => s.id);

	// If fewer than minimum, add the top-scoring agents to reach minimum
	if (selected.length < MIN_AUTO_AGENTS) {
		for (const s of scores) {
			if (!selected.includes(s.id)) {
				selected.push(s.id);
			}
			if (selected.length >= MIN_AUTO_AGENTS) break;
		}
	}

	return selected;
}

/** Derive a short display title from a user prompt (first line, truncated). */
export function deriveTitle(prompt: string): string {
	const firstLine = prompt.split('\n')[0].trim();
	if (firstLine.length <= 80) return firstLine;
	return `${firstLine.slice(0, 77)}...`;
}

export function registerTaskRoutes(app: Hono, deps: RouteDeps): void {
	const { container, taskRegistry, taskQueue, pool } = deps;
	const logger = container.createLogger('TaskRoutes');

	// POST /api/tasks — queue a new swarm analysis
	app.post('/api/tasks', async (c) => {
		let rawBody: unknown;
		try {
			rawBody = await c.req.json();
		} catch {
			return c.json({ error: 'Invalid JSON body' }, 400);
		}

		const parsed = createTaskSchema.safeParse(rawBody);
		if (!parsed.success) {
			const message = parsed.error.issues
				.map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
				.join('; ');
			return c.json({ error: message }, 400);
		}

		const { prompt } = parsed.data;

		// ── Validate & normalize custom agents ──────────────────────────────
		let customAgents: CustomAgentDefinition[] | undefined;
		if (parsed.data.customAgents && parsed.data.customAgents.length > 0) {
			customAgents = [];
			const seenIds = new Set<string>();
			for (const ca of parsed.data.customAgents) {
				const normalized = normalizeAgentId(ca.id);
				if (BUILTIN_AGENT_IDS.has(normalized) || BUILTIN_AGENT_IDS.has(ca.id)) {
					return c.json({ error: `Custom agent ID "${ca.id}" conflicts with built-in agent` }, 400);
				}
				if (seenIds.has(normalized)) {
					return c.json({ error: `Duplicate custom agent ID: "${ca.id}"` }, 400);
				}
				seenIds.add(normalized);
				customAgents.push({ ...ca, id: normalized });
			}
		}

		// ── Resolve & deduplicate selected agents ───────────────────────────
		const rawBuiltin =
			parsed.data.selectedAgents !== undefined ? parsed.data.selectedAgents : selectAgentsByPrompt(prompt);
		const builtinSelected = [...new Set(rawBuiltin)];
		const invalidIds = builtinSelected.filter((id) => !BUILTIN_AGENT_IDS.has(id));
		if (invalidIds.length > 0) {
			return c.json({ error: `Invalid agent IDs: ${invalidIds.join(', ')}. Valid: ${ALL_AGENT_IDS.join(', ')}` }, 400);
		}

		const selectedAgents = [...new Set([...builtinSelected, ...(customAgents?.map((a) => a.id) ?? [])])];
		if (selectedAgents.length < 2) {
			return c.json({ error: 'At least 2 agents are required' }, 400);
		}
		if (selectedAgents.length > MAX_TOTAL_AGENTS) {
			return c.json({ error: `Maximum ${MAX_TOTAL_AGENTS} total agents allowed` }, 400);
		}

		const taskId = uuid();
		const title = deriveTitle(prompt);

		// Commit the task row BEFORE publishing to RabbitMQ so consumers never
		// race an uncommitted row or recreate a task with title = NULL.
		try {
			await pool.query(
				`INSERT INTO tasks (task_id, prompt, title, selected_agents, status, started_at) VALUES ($1, $2, $3, $4, 'queued', NOW())`,
				[taskId, prompt, title, JSON.stringify(selectedAgents)],
			);
		} catch (err) {
			logger.error('Failed to persist task', err, { taskId });
			return c.json({ error: 'Failed to queue task' }, 503);
		}

		try {
			await taskQueue.publish({
				taskId,
				prompt,
				title,
				selectedAgents: builtinSelected,
				customAgents,
			});
		} catch (err) {
			logger.error('Failed to publish task to queue', err, { taskId });
			await pool
				.query(`UPDATE tasks SET status = 'failed', completed_at = NOW() WHERE task_id = $1 AND status = 'queued'`, [
					taskId,
				])
				.catch((cleanupErr) =>
					logger.warn('Failed to mark unqueued task as failed', {
						taskId,
						error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
					}),
				);
			taskRegistry.notifyChange();
			return c.json({ error: 'Failed to queue task' }, 503);
		}

		taskRegistry.notifyChange();
		return c.json({ taskId, title, selectedAgents, status: 'queued' }, 201);
	});

	// GET /api/tasks — list all tasks
	app.get('/api/tasks', async (c) => {
		return c.json(await taskRegistry.getAllSummaries());
	});

	// POST /api/tasks/:id/cancel — cancel a running or queued task
	app.post('/api/tasks/:id/cancel', async (c) => {
		const taskId = c.req.param('id');
		if (!isValidEntityId(taskId)) {
			return c.json({ error: 'Invalid task ID' }, 400);
		}

		const manifest = await taskRegistry.getManifestEntry(taskId);
		if (!manifest) return c.json({ error: 'Task not found or not cancellable' }, 404);

		if (manifest.status === 'cancelled') {
			return c.json({ cancelled: taskId });
		}

		if (manifest.status === 'queued' || manifest.status === 'running') {
			const task = taskRegistry.get(taskId);
			if (task) {
				await cancelSwarmTask(task, container, logger);
				taskRegistry.notifyChange();
				return c.json({ cancelled: taskId });
			}

			// Task may be queued or in the startup window between DB 'running' and taskRegistry.add().
			// Transition DB status atomically, then check again in case the live handle just registered.
			const { rowCount } = await pool.query(
				`UPDATE tasks SET status = 'cancelled', completed_at = NOW() WHERE task_id = $1 AND status IN ('queued', 'running')`,
				[taskId],
			);

			const lateTask = taskRegistry.get(taskId);
			if (lateTask) {
				await cancelSwarmTask(lateTask, container, logger);
				taskRegistry.notifyChange();
				return c.json({ cancelled: taskId });
			}

			if (rowCount && rowCount > 0) {
				taskRegistry.notifyChange();
				return c.json({ cancelled: taskId });
			}

			// Re-check status in case a concurrent request cancelled it first
			const recheck = await taskRegistry.getManifestEntry(taskId);
			if (recheck?.status === 'cancelled') {
				return c.json({ cancelled: taskId });
			}
		}

		return c.json({ error: 'Task not found or not cancellable' }, 404);
	});
}
