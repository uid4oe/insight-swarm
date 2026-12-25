// ── SSE Routes ───────────────────────────────────────────────────────────────
// GET /api/tasks/:id/events — Server-Sent Events stream for live task updates

import type { Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { SwarmTask } from '../../../application/types.js';
import type { SwarmEvents } from '../../../domain/events.js';
import type { Logger } from '../../../domain/ports/logger.js';
import type { TaskStatus } from '../../../domain/types.js';
import type { RouteDeps, TaskSummary } from '../types.js';
import { isValidEntityId } from './validation.js';

type SSEStream = Parameters<Parameters<typeof streamSSE>[1]>[0];

const DEFAULT_MAX_TASK_SSE_CONNECTIONS = 200;
const MAX_BUFFERED_EVENTS = 500;
const MAX_SNAPSHOT_RESYNC_ATTEMPTS = 3;

export interface TaskSSEOptions {
	maxConnections?: number;
	maxBufferedEvents?: number;
}

const ALL_SWARM_EVENTS: readonly (keyof SwarmEvents)[] = [
	'finding:created',
	'connection:created',
	'reaction:completed',
	'thesis:created',
	'thesis:voted',
	'round:advanced',
	'agent:status',
	'agent:died',
	'activity:logged',
	'agents:planned',
];

const SNAPSHOT_FINDINGS_LIMIT = 500;
const SNAPSHOT_ACTIVITY_LIMIT = 100;
const EVENT_BUS_HEALTH_POLL_MS = 2_000;

interface SSEWriter {
	readonly aborted: boolean;
	write(event: string, data: string): Promise<boolean>;
	flush(): Promise<void>;
	onAbort(cb: () => void): () => void;
}

function createSSEWriter(stream: SSEStream, logger: Logger, taskId: string): SSEWriter {
	let aborted = stream.aborted;
	let chain: Promise<void> = Promise.resolve();
	const abortListeners = new Set<() => void>();

	const markAborted = () => {
		if (aborted) return;
		aborted = true;
		for (const listener of [...abortListeners]) {
			try {
				listener();
			} catch {
				// Ignore listener errors during abort cleanup
			}
		}
		abortListeners.clear();
	};

	stream.onAbort(() => markAborted());

	const write = (event: string, data: string): Promise<boolean> => {
		const next = chain.then(async () => {
			if (aborted || stream.aborted) {
				markAborted();
				return false;
			}
			try {
				await stream.writeSSE({ event, data });
				return true;
			} catch (err) {
				logger.warn('SSE write failed, closing task stream', {
					taskId,
					event,
					error: err instanceof Error ? err.message : String(err),
				});
				markAborted();
				return false;
			}
		});
		chain = next.then(() => undefined);
		return next;
	};

	return {
		get aborted() {
			return aborted || stream.aborted;
		},
		write,
		flush: () => chain,
		onAbort: (cb) => {
			if (aborted || stream.aborted) {
				cb();
				return () => {};
			}
			abortListeners.add(cb);
			return () => {
				abortListeners.delete(cb);
			};
		},
	};
}

function isTerminalStatus(status: TaskStatus | undefined): status is 'completed' | 'failed' | 'cancelled' {
	return status === 'completed' || status === 'failed' || status === 'cancelled';
}

function terminalEventFor(
	status: TaskStatus | undefined,
	outcome?: 'completed' | 'failed',
): 'task:completed' | 'task:cancelled' | 'task:failed' {
	if (status === 'cancelled') return 'task:cancelled';
	if (status === 'completed') return 'task:completed';
	if (status === 'failed') return 'task:failed';
	return outcome === 'completed' ? 'task:completed' : 'task:failed';
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Poll `check` every `intervalMs` until it returns true, task finishes, or stream aborts. */
async function pollUntil(
	writer: SSEWriter,
	check: () => Promise<boolean>,
	opts: { intervalMs: number; maxMs: number; taskPromise?: Promise<unknown> },
	logger: Logger,
	taskId: string,
): Promise<'matched' | 'timeout' | 'aborted' | 'task_done'> {
	let aborted = writer.aborted;
	let resolveAbort: (() => void) | null = null;
	const abortPromise = new Promise<void>((resolve) => {
		resolveAbort = resolve;
	});
	const unsubscribeAbort = writer.onAbort(() => {
		aborted = true;
		resolveAbort?.();
	});

	let taskDone = false;
	let resolveTaskDone: (() => void) | null = null;
	const taskDonePromise = new Promise<void>((resolve) => {
		resolveTaskDone = resolve;
	});
	opts.taskPromise?.then(
		() => {
			taskDone = true;
			resolveTaskDone?.();
		},
		() => {
			taskDone = true;
			resolveTaskDone?.();
		},
	);

	try {
		let elapsed = 0;
		while (elapsed < opts.maxMs && !aborted && !taskDone) {
			let sleepTimer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([
				new Promise<void>((r) => {
					sleepTimer = setTimeout(r, opts.intervalMs);
				}),
				abortPromise,
				taskDonePromise,
			]);
			clearTimeout(sleepTimer);
			elapsed += opts.intervalMs;
			if (aborted || writer.aborted) return 'aborted';
			if (taskDone) return 'task_done';

			try {
				if (await check()) return 'matched';
			} catch (err) {
				logger.warn('SSE poll check failed, retrying on next interval', {
					taskId,
					error: err instanceof Error ? err.message : String(err),
				});
			}
			if (aborted || writer.aborted) return 'aborted';

			const heartbeatSent = await writer.write('heartbeat', '');
			if (!heartbeatSent) return 'aborted';
		}
		return aborted || writer.aborted ? 'aborted' : taskDone ? 'task_done' : 'timeout';
	} finally {
		unsubscribeAbort();
	}
}

type SnapshotResult = { ok: true; status: TaskStatus | undefined } | { ok: false; reason: 'db_error' | 'write_error' };

/** Send the current DB state as an initial snapshot event and return the persisted task status. */
async function sendSnapshot(
	writer: SSEWriter,
	task: SwarmTask,
	deps: RouteDeps,
	logger: Logger,
): Promise<SnapshotResult> {
	let agentMeta: Awaited<ReturnType<RouteDeps['taskRegistry']['getAgentMeta']>>;
	let manifest: Awaited<ReturnType<RouteDeps['taskRegistry']['getManifestEntry']>>;
	let roundState: Awaited<ReturnType<SwarmTask['db']['getRoundState']>>;
	let agents: Awaited<ReturnType<SwarmTask['db']['getAgentStatuses']>>;
	let findings: Awaited<ReturnType<SwarmTask['db']['queryFindings']>>;
	let connections: Awaited<ReturnType<SwarmTask['db']['getConnections']>>;
	let theses: Awaited<ReturnType<SwarmTask['db']['getTheses']>>;
	let activity: Awaited<ReturnType<SwarmTask['db']['getRecentActivity']>>;

	try {
		[agentMeta, manifest, roundState, agents, findings, connections, theses, activity] = await Promise.all([
			deps.taskRegistry.getAgentMeta(task.taskId),
			deps.taskRegistry.getManifestEntry(task.taskId),
			task.db.getRoundState(),
			task.db.getAgentStatuses(),
			task.db.queryFindings({ limit: SNAPSHOT_FINDINGS_LIMIT }),
			task.db.getConnections(),
			task.db.getTheses(),
			task.db.getRecentActivity(SNAPSHOT_ACTIVITY_LIMIT),
		]);
	} catch (err) {
		logger.warn('Failed to load task snapshot for SSE', {
			taskId: task.taskId,
			error: err instanceof Error ? err.message : String(err),
		});
		return { ok: false, reason: 'db_error' };
	}

	const initialState = {
		roundState,
		agents,
		findings,
		connections,
		theses,
		activity,
		status: manifest?.status ?? 'running',
		agentMeta: agentMeta ?? [],
	};
	const written = await writer.write('snapshot', JSON.stringify(initialState));
	if (!written) {
		return { ok: false, reason: 'write_error' };
	}
	return { ok: true, status: manifest?.status };
}

// ── Streaming Modes ──────────────────────────────────────────────────────────

type StreamOutcome = 'completed' | 'failed' | 'aborted';

/**
 * Subscribe to the RabbitMQ event bus BEFORE sending the initial snapshot so
 * events emitted while the snapshot query runs are buffered and flushed in order.
 * Returns 'bus_closed' if the bus closes mid-stream so the caller can fall back to polling.
 */
async function streamViaEventBusWithSnapshot(
	writer: SSEWriter,
	task: SwarmTask,
	deps: RouteDeps,
	logger: Logger,
	maxBufferedEvents: number,
): Promise<StreamOutcome | 'already_terminal' | 'bus_closed'> {
	let cleanedUp = writer.aborted;
	let buffering = true;
	let bufferOverflow = false;
	const bufferedEvents: Array<{
		event: keyof SwarmEvents;
		data: SwarmEvents[keyof SwarmEvents];
	}> = [];
	let heartbeatInterval: ReturnType<typeof setInterval> | undefined;
	let busHealthInterval: ReturnType<typeof setInterval> | undefined;
	let unsubscribeClose: (() => void) | undefined;
	let unsubscribeAbort: (() => void) | undefined;
	let resolveAbort: (() => void) | null = null;
	const abortPromise = new Promise<'aborted'>((resolve) => {
		resolveAbort = () => resolve('aborted');
	});
	let busClosed = false;
	let resolveBusClosed: (() => void) | null = null;
	const busClosedPromise = new Promise<'bus_closed'>((resolve) => {
		resolveBusClosed = () => resolve('bus_closed');
	});
	const handlers: Array<{
		event: keyof SwarmEvents;
		handler: (data: SwarmEvents[keyof SwarmEvents]) => void;
	}> = [];

	const signalBusClosed = () => {
		if (busClosed || cleanedUp) return;
		busClosed = true;
		resolveBusClosed?.();
	};

	const cleanup = () => {
		if (cleanedUp) return;
		cleanedUp = true;
		try {
			if (heartbeatInterval) clearInterval(heartbeatInterval);
			if (busHealthInterval) clearInterval(busHealthInterval);
			unsubscribeClose?.();
			unsubscribeAbort?.();
			for (const { event, handler } of handlers) {
				try {
					task.eventBus.off(event, handler as never);
				} catch (err) {
					logger.warn('Failed to unsubscribe event bus handler during SSE cleanup', {
						taskId: task.taskId,
						event,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			}
		} finally {
			bufferedEvents.length = 0;
			resolveAbort?.();
		}
	};

	// Register abort handler FIRST so cleanup fires even if subscription setup is slow
	unsubscribeAbort = writer.onAbort(() => cleanup());
	if (cleanedUp) return 'aborted';

	unsubscribeClose = task.eventBus.onClose?.(() => signalBusClosed());

	const subscriptionPromises: Promise<void>[] = [];
	for (const eventName of ALL_SWARM_EVENTS) {
		const handler = (data: SwarmEvents[keyof SwarmEvents]) => {
			if (cleanedUp) return;
			if (buffering) {
				if (bufferOverflow) return;
				if (bufferedEvents.length >= maxBufferedEvents) {
					bufferOverflow = true;
					bufferedEvents.length = 0;
					logger.warn('SSE event buffer overflow during snapshot load, scheduling resync', {
						taskId: task.taskId,
						maxBufferedEvents,
					});
					return;
				}
				bufferedEvents.push({ event: eventName, data });
				return;
			}
			void writer.write(eventName, JSON.stringify(data)).then((ok) => {
				if (!ok) cleanup();
			});
		};
		const result = task.eventBus.on(eventName, handler as never);
		if (result instanceof Promise) subscriptionPromises.push(result);
		handlers.push({ event: eventName, handler });
	}

	try {
		await Promise.all(subscriptionPromises);
	} catch (err) {
		logger.warn('Failed to subscribe to task event bus, falling back to polling', {
			taskId: task.taskId,
			error: err instanceof Error ? err.message : String(err),
		});
		cleanup();
		return 'bus_closed';
	}
	if (cleanedUp) return 'aborted';

	let resyncAttempts = 0;
	while (!cleanedUp) {
		const snapshotResult = await sendSnapshot(writer, task, deps, logger);
		if (cleanedUp) return 'aborted';
		if (!snapshotResult.ok) {
			cleanup();
			return snapshotResult.reason === 'db_error' ? 'bus_closed' : 'aborted';
		}

		if (isTerminalStatus(snapshotResult.status)) {
			cleanup();
			await writer.write(terminalEventFor(snapshotResult.status), JSON.stringify({ taskId: task.taskId }));
			return 'already_terminal';
		}

		if (!bufferOverflow) {
			// Drain buffered events FIFO before opening direct live writes.
			while (bufferedEvents.length > 0 && !cleanedUp && !bufferOverflow) {
				const next = bufferedEvents.shift();
				if (!next) break;
				const written = await writer.write(next.event, JSON.stringify(next.data));
				if (!written) {
					cleanup();
					return 'aborted';
				}
			}
			if (cleanedUp) return 'aborted';
			if (!bufferOverflow) {
				buffering = false;
				break;
			}
		}

		resyncAttempts++;
		if (resyncAttempts >= MAX_SNAPSHOT_RESYNC_ATTEMPTS) {
			logger.warn('SSE event buffer repeatedly overflowed during snapshot resync, falling back to polling', {
				taskId: task.taskId,
				attempts: resyncAttempts,
			});
			cleanup();
			return 'bus_closed';
		}

		bufferOverflow = false;
		bufferedEvents.length = 0;
	}
	if (cleanedUp) return 'aborted';

	if (busClosed || task.eventBus.isClosed) {
		cleanup();
		return 'bus_closed';
	}

	heartbeatInterval = setInterval(() => {
		if (cleanedUp) return;
		void writer.write('heartbeat', '').then((ok) => {
			if (!ok) cleanup();
		});
	}, 15_000);

	busHealthInterval = setInterval(() => {
		if (cleanedUp) return;
		if (task.eventBus.isClosed) signalBusClosed();
	}, EVENT_BUS_HEALTH_POLL_MS);

	const outcome = await Promise.race<StreamOutcome | 'bus_closed'>([
		task.promise.then(
			() => 'completed' as const,
			() => 'failed' as const,
		),
		abortPromise,
		busClosedPromise,
	]);

	cleanup();
	return outcome;
}

/**
 * Fallback: poll the DB periodically and send snapshots when counts change.
 * Used when the RabbitMQ event bus is closed on connect or closes mid-stream.
 */
async function streamViaPolling(
	writer: SSEWriter,
	task: SwarmTask,
	deps: RouteDeps,
	logger: Logger,
): Promise<StreamOutcome> {
	if (writer.aborted) return 'aborted';
	let lastHash = '';
	let resolveAbort: (() => void) | null = null;
	const abortPromise = new Promise<'aborted'>((resolve) => {
		resolveAbort = () => resolve('aborted');
	});
	const unsubscribeAbort = writer.onAbort(() => resolveAbort?.());

	try {
		const pollResult = await pollUntil(
			writer,
			async () => {
				const counts = await task.db.getCounts().catch((err) => {
					logger.warn('Failed to poll task counts for SSE', {
						taskId: task.taskId,
						error: err instanceof Error ? err.message : String(err),
					});
					return null;
				});
				if (!counts) return false;

				const hash = `${counts.findings}-${counts.connections}-${counts.theses}`;
				if (hash !== lastHash) {
					const snap = await sendSnapshot(writer, task, deps, logger);
					// Only advance lastHash after a successful snapshot so transient DB errors retry next tick.
					if (snap.ok) {
						lastHash = hash;
					}
				}
				return false; // never "matched" — run until task finishes
			},
			{ intervalMs: 2_000, maxMs: 1_800_000, taskPromise: task.promise },
			logger,
			task.taskId,
		);

		if (pollResult === 'aborted' || writer.aborted) {
			return 'aborted';
		}

		// Send final snapshot on task completion
		if (pollResult === 'task_done') {
			await sendSnapshot(writer, task, deps, logger);
			if (writer.aborted) return 'aborted';
		}

		// Race task.promise against client abort so disconnects exit immediately
		return await Promise.race<StreamOutcome>([
			task.promise.then(
				() => 'completed' as const,
				() => 'failed' as const,
			),
			abortPromise,
		]);
	} finally {
		unsubscribeAbort();
	}
}

/** Subscribe to a live task's events and stream them as SSE. */
async function streamLiveTaskEvents(
	writer: SSEWriter,
	task: SwarmTask,
	deps: RouteDeps,
	logger: Logger,
	maxBufferedEvents: number,
): Promise<void> {
	let outcome: StreamOutcome;

	if (task.eventBus.isClosed) {
		const initial = await sendSnapshot(writer, task, deps, logger);
		if (writer.aborted) return;
		if (initial.ok && isTerminalStatus(initial.status)) {
			await writer.write(terminalEventFor(initial.status), JSON.stringify({ taskId: task.taskId }));
			return;
		}
		outcome = await streamViaPolling(writer, task, deps, logger);
	} else {
		const busResult = await streamViaEventBusWithSnapshot(writer, task, deps, logger, maxBufferedEvents);
		if (busResult === 'already_terminal' || busResult === 'aborted') return;
		outcome = busResult === 'bus_closed' ? await streamViaPolling(writer, task, deps, logger) : busResult;
	}

	if (outcome === 'aborted' || writer.aborted) return;

	// Re-check persisted status so tasks cancelled mid-run emit task:cancelled
	const finalManifest = await deps.taskRegistry.getManifestEntry(task.taskId).catch((err) => {
		logger.warn('Failed to fetch final task status for SSE', {
			taskId: task.taskId,
			error: err instanceof Error ? err.message : String(err),
		});
		return undefined;
	});
	const terminalEvent = terminalEventFor(finalManifest?.status, outcome);

	await writer.write(terminalEvent, JSON.stringify({ taskId: task.taskId }));
}

// ── Route Registration ───────────────────────────────────────────────────────

export function registerSSERoutes(app: Hono, deps: RouteDeps, options: TaskSSEOptions = {}): void {
	const { taskRegistry, container } = deps;
	const logger = container.createLogger('SSERoutes');
	const maxConnections = options.maxConnections ?? DEFAULT_MAX_TASK_SSE_CONNECTIONS;
	const maxBufferedEvents = options.maxBufferedEvents ?? MAX_BUFFERED_EVENTS;

	let activeConnections = 0;

	const openTrackedStream = (c: Context, taskId: string, run: (writer: SSEWriter) => Promise<void>) => {
		if (activeConnections >= maxConnections) {
			return c.json({ error: 'Too many active event streams' }, 503);
		}

		activeConnections++;
		let slotReleased = false;
		const releaseSlot = () => {
			if (slotReleased) return;
			slotReleased = true;
			activeConnections = Math.max(0, activeConnections - 1);
		};

		c.header('X-Accel-Buffering', 'no');

		return streamSSE(c, async (stream) => {
			const writer = createSSEWriter(stream, logger, taskId);
			writer.onAbort(() => releaseSlot());
			try {
				await run(writer);
			} catch (err) {
				logger.warn('Unhandled error in task SSE stream', {
					taskId,
					error: err instanceof Error ? err.message : String(err),
				});
			} finally {
				await writer.flush();
				releaseSlot();
			}
		});
	};

	app.get('/api/tasks/:id/events', async (c) => {
		const taskId = c.req.param('id');
		if (!isValidEntityId(taskId)) {
			return c.json({ error: 'Invalid task ID' }, 400);
		}

		if (activeConnections >= maxConnections) {
			return c.json({ error: 'Too many active event streams' }, 503);
		}

		const task = taskRegistry.get(taskId);

		// Task is already live — stream directly
		if (task) {
			return openTrackedStream(c, taskId, (writer) =>
				streamLiveTaskEvents(writer, task, deps, logger, maxBufferedEvents),
			);
		}

		// Check if task exists in DB
		let manifest: TaskSummary | undefined;
		try {
			manifest = await taskRegistry.getManifestEntry(taskId);
		} catch (err) {
			logger.warn('Failed to look up task manifest for SSE', {
				taskId,
				error: err instanceof Error ? err.message : String(err),
			});
			return c.json({ error: 'Failed to load task state' }, 503);
		}
		if (!manifest) return c.json({ error: 'Task not found' }, 404);

		// Task is queued — wait for consumer to pick it up, then stream
		if (manifest.status === 'queued') {
			return openTrackedStream(c, taskId, async (writer) => {
				const queuedSent = await writer.write('task:queued', JSON.stringify({ taskId, status: 'queued' }));
				if (!queuedSent) return;

				const immediateLive = taskRegistry.get(taskId);
				if (immediateLive) {
					await streamLiveTaskEvents(writer, immediateLive, deps, logger, maxBufferedEvents);
					return;
				}

				const result = await pollUntil(
					writer,
					async () => {
						const liveTask = taskRegistry.get(taskId);
						if (liveTask) return true;

						// Check if task finished/cancelled/failed while queued
						const current = await taskRegistry.getManifestEntry(taskId).catch((err) => {
							logger.warn('Failed to poll queued task manifest for SSE', {
								taskId,
								error: err instanceof Error ? err.message : String(err),
							});
							return undefined;
						});
						if (current && isTerminalStatus(current.status)) {
							await writer.write(terminalEventFor(current.status), JSON.stringify({ taskId }));
							return true; // stop polling
						}
						return false;
					},
					{ intervalMs: 5_000, maxMs: 300_000 },
					logger,
					taskId,
				);

				// If we found a live task, stream it
				if (result === 'matched') {
					const liveTask = taskRegistry.get(taskId);
					if (liveTask) {
						await streamLiveTaskEvents(writer, liveTask, deps, logger, maxBufferedEvents);
						return;
					}
				}

				if (result === 'timeout') {
					await writer.write('task:failed', JSON.stringify({ taskId, message: 'Task did not start within timeout' }));
				}
			});
		}

		// Task already finished — not streamable
		return c.json({ error: 'Task already finished', status: manifest.status }, 400);
	});
}
