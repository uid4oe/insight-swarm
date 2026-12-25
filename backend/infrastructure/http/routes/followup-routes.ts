// ── Follow-up Routes ─────────────────────────────────────────────────────────
// POST /api/tasks/:id/followup — ask a follow-up question about a completed task

import type { Hono } from 'hono';
import { z } from 'zod';
import { answerFollowup } from '../../../application/followup-service.js';
import type { RouteDeps } from '../types.js';
import { getDbForTask } from './task-detail-routes.js';
import { isValidEntityId } from './validation.js';

const followupBodySchema = z.object({
	question: z
		.string()
		.trim()
		.min(1, 'question is required (max 1000 characters)')
		.max(1000, 'question is required (max 1000 characters)'),
});

export function registerFollowupRoutes(app: Hono, deps: RouteDeps): void {
	const { taskRegistry, container } = deps;
	const logger = container.createLogger('FollowupRoutes');

	app.post('/api/tasks/:id/followup', async (c) => {
		const taskId = c.req.param('id');
		if (!isValidEntityId(taskId)) {
			return c.json({ error: 'Invalid task ID' }, 400);
		}

		let rawBody: unknown;
		try {
			rawBody = await c.req.json();
		} catch {
			return c.json({ error: 'Invalid JSON body' }, 400);
		}

		const parsed = followupBodySchema.safeParse(rawBody);
		if (!parsed.success) {
			const message = parsed.error.issues
				.map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
				.join('; ');
			return c.json({ error: message }, 400);
		}

		const { question } = parsed.data;

		const manifest = await taskRegistry.getManifestEntry(taskId);
		if (!manifest) {
			return c.json({ error: 'Task not found' }, 404);
		}
		if (manifest.status !== 'completed' && manifest.status !== 'failed') {
			return c.json({ error: 'Task not yet completed' }, 400);
		}

		const db = await getDbForTask(deps, taskId);
		if (!db) {
			return c.json({ error: 'Task not found' }, 404);
		}

		try {
			const answer = await answerFollowup(db, container.config.geminiModel, taskId, question, manifest.prompt, {
				rateLimiter: container.rateLimiter,
				circuitBreaker: container.circuitBreaker,
			});
			return c.json({ answer });
		} catch (err) {
			logger.error('Follow-up question failed', err, { taskId });
			return c.json({ error: 'Failed to generate answer' }, 500);
		}
	});
}
