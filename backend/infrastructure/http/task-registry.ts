// ── Task Registry ────────────────────────────────────────────────────────────
// Tracks live SwarmTask runtime handles (db, eventBus, agents, promise).
// All status/timestamp/metadata reads are authoritative from Postgres.

import { EventEmitter } from 'node:events';
import type pg from 'pg';
import type { SwarmTask } from '../../application/types.js';
import type { AgentMeta } from '../../domain/agents.js';
import type { Logger } from '../../domain/ports/logger.js';
import type { TaskSummary } from './types.js';

const TASK_SUMMARY_COLUMNS = 'task_id, prompt, title, selected_agents, status, started_at, completed_at';
const DEFAULT_SUMMARY_LIMIT = 200;

function rowToTaskSummary(r: Record<string, unknown>): TaskSummary {
	return {
		taskId: r.task_id as string,
		prompt: r.prompt as string,
		title: r.title as string,
		selectedAgents: (r.selected_agents as string[]) ?? [],
		status: r.status as TaskSummary['status'],
		startedAt: (r.started_at as Date).toISOString(),
		completedAt: r.completed_at ? (r.completed_at as Date).toISOString() : null,
	};
}

export class TaskRegistry {
	private pool: pg.Pool;
	private logger: Logger;
	// Runtime handles kept for 60s post-completion so SSE/API can read final state
	private liveHandles = new Map<string, SwarmTask>();
	// Strictly in-flight tasks (removed immediately once task.promise settles)
	private activeTasks = new Map<string, SwarmTask>();

	/** Global event emitter for task list changes. Subscribers (e.g. global SSE) listen for 'task:changed'. */
	readonly events = new EventEmitter();

	constructor(pool: pg.Pool, logger: Logger) {
		this.pool = pool;
		this.logger = logger;
		this.events.setMaxListeners(50);
	}

	/** Mark any tasks that were "running" at crash time as "failed". */
	async initialize(): Promise<void> {
		await this.pool.query(`UPDATE tasks SET status = 'failed', completed_at = NOW() WHERE status = 'running'`);
	}

	add(task: SwarmTask): void {
		this.liveHandles.set(task.taskId, task);
		this.activeTasks.set(task.taskId, task);

		task.promise
			.catch((err) => {
				this.logger.error(`Task ${task.taskId} failed`, err);
			})
			.finally(() => {
				if (this.activeTasks.get(task.taskId) === task) {
					this.activeTasks.delete(task.taskId);
				}
				// Remove from live handles after a delay so SSE/API can still access db/eventBus.
				// Guard by handle identity so an earlier attempt's timer cannot evict a retried task.
				const cleanupTimer = setTimeout(() => {
					if (this.liveHandles.get(task.taskId) === task) {
						this.liveHandles.delete(task.taskId);
					}
				}, 60_000);
				cleanupTimer.unref?.();
			});
	}

	get(taskId: string): SwarmTask | undefined {
		return this.liveHandles.get(taskId);
	}

	/** Return only currently running tasks (excludes completed handles in the 60s SSE grace window). */
	getLiveTasks(): SwarmTask[] {
		return [...this.activeTasks.values()];
	}

	async getManifestEntry(taskId: string): Promise<TaskSummary | undefined> {
		const { rows } = await this.pool.query(`SELECT ${TASK_SUMMARY_COLUMNS} FROM tasks WHERE task_id = $1`, [taskId]);
		if (rows.length === 0) return undefined;
		return rowToTaskSummary(rows[0] as Record<string, unknown>);
	}

	/** Notify all global SSE subscribers that the task list changed. */
	notifyChange(): void {
		this.events.emit('task:changed');
	}

	async updateTaskForRetry(taskId: string, retryCount: number): Promise<void> {
		await this.pool.query(
			`UPDATE tasks SET status = $1, retry_count = $2 WHERE task_id = $3 AND status != 'cancelled'`,
			['queued', retryCount, taskId],
		);
		this.notifyChange();
	}

	async markTaskFailed(taskId: string, retryCount: number): Promise<void> {
		await this.pool.query(
			`UPDATE tasks SET status = $1, completed_at = NOW(), retry_count = $2 WHERE task_id = $3 AND status != 'cancelled'`,
			['failed', retryCount, taskId],
		);
		this.notifyChange();
	}

	async getAgentMeta(taskId: string): Promise<AgentMeta[] | null> {
		const { rows } = await this.pool.query('SELECT agent_meta FROM tasks WHERE task_id = $1', [taskId]);
		if (rows.length === 0 || rows[0].agent_meta == null) return null;
		return rows[0].agent_meta as AgentMeta[];
	}

	async getAllSummaries(limit = DEFAULT_SUMMARY_LIMIT): Promise<TaskSummary[]> {
		const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_SUMMARY_LIMIT;
		const { rows } = await this.pool.query(
			`SELECT ${TASK_SUMMARY_COLUMNS} FROM tasks ORDER BY started_at DESC LIMIT $1`,
			[safeLimit],
		);
		return rows.map((r: Record<string, unknown>) => rowToTaskSummary(r));
	}
}

export async function createTaskRegistry(pool: pg.Pool, logger: Logger): Promise<TaskRegistry> {
	const registry = new TaskRegistry(pool, logger);
	await registry.initialize();
	return registry;
}
