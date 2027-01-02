// ── Global SSE Routes ────────────────────────────────────────────────────────
// GET /api/events — Server-Sent Events stream for task list updates.
// Replaces frontend polling of GET /api/tasks.

import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { RouteDeps } from '../types.js';

const DEFAULT_MAX_GLOBAL_SSE_CONNECTIONS = 100;
const HEARTBEAT_INTERVAL_MS = 15_000;

export interface GlobalSSEOptions {
	maxConnections?: number;
}

interface GlobalSSEClient {
	send(event: string, data: string): void;
}

export function registerGlobalSSERoutes(app: Hono, deps: RouteDeps, options: GlobalSSEOptions = {}): void {
	const { taskRegistry, container } = deps;
	const logger = container.createLogger('GlobalSSERoutes');
	const maxConnections = options.maxConnections ?? DEFAULT_MAX_GLOBAL_SSE_CONNECTIONS;

	let activeConnections = 0;
	const clients = new Set<GlobalSSEClient>();
	let listenerAttached = false;
	let broadcastInFlight = false;
	let broadcastPending = false;

	const runBroadcast = async (): Promise<void> => {
		if (broadcastInFlight) {
			broadcastPending = true;
			return;
		}
		broadcastInFlight = true;
		try {
			do {
				broadcastPending = false;
				if (clients.size === 0) break;

				let payload: string;
				try {
					const updated = await taskRegistry.getAllSummaries();
					payload = JSON.stringify(updated);
				} catch (err) {
					logger.warn('Failed to fetch task summaries for global SSE broadcast', {
						error: err instanceof Error ? err.message : String(err),
					});
					continue;
				}

				if (clients.size === 0) break;
				for (const client of [...clients]) {
					client.send('tasks', payload);
				}
			} while (broadcastPending && clients.size > 0);
		} finally {
			broadcastInFlight = false;
		}
	};

	const onTaskChanged = () => {
		void runBroadcast();
	};

	const addClient = (client: GlobalSSEClient) => {
		clients.add(client);
		if (!listenerAttached) {
			taskRegistry.events.on('task:changed', onTaskChanged);
			listenerAttached = true;
		}
	};

	const removeClient = (client: GlobalSSEClient) => {
		clients.delete(client);
		if (clients.size === 0 && listenerAttached) {
			taskRegistry.events.off('task:changed', onTaskChanged);
			listenerAttached = false;
		}
	};

	app.get('/api/events', (c) => {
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
			let aborted = stream.aborted;
			let resolveAbort: (() => void) | null = null;
			const abortPromise = new Promise<void>((resolve) => {
				resolveAbort = resolve;
			});
			let writeChain: Promise<void> = Promise.resolve();
			let heartbeat: ReturnType<typeof setInterval> | undefined;
			let receivedBroadcast = false;

			const disconnect = () => {
				if (aborted) return;
				aborted = true;
				if (heartbeat) {
					clearInterval(heartbeat);
					heartbeat = undefined;
				}
				removeClient(client);
				releaseSlot();
				resolveAbort?.();
			};

			const enqueueWrite = (event: string, data: string): Promise<boolean> => {
				const next = writeChain.then(async () => {
					if (aborted || stream.aborted) {
						disconnect();
						return false;
					}
					try {
						await stream.writeSSE({ event, data });
						return true;
					} catch (err) {
						logger.warn('Global SSE write failed, closing stream', {
							event,
							error: err instanceof Error ? err.message : String(err),
						});
						disconnect();
						return false;
					}
				});
				writeChain = next.then(() => undefined);
				return next;
			};

			const client: GlobalSSEClient = {
				send: (event, data) => {
					receivedBroadcast = true;
					void enqueueWrite(event, data);
				},
			};

			// Register abort listener before any await so early disconnects release slots and listeners.
			stream.onAbort(() => disconnect());

			try {
				if (aborted) return;

				addClient(client);

				let initialPayload: string;
				try {
					const tasks = await taskRegistry.getAllSummaries();
					initialPayload = JSON.stringify(tasks);
				} catch (err) {
					logger.warn('Failed to fetch initial task summaries for global SSE', {
						error: err instanceof Error ? err.message : String(err),
					});
					return;
				}
				if (aborted) return;

				if (!receivedBroadcast) {
					const sent = await enqueueWrite('tasks', initialPayload);
					if (!sent || aborted) return;
				}

				heartbeat = setInterval(() => {
					if (aborted) return;
					void enqueueWrite('heartbeat', '');
				}, HEARTBEAT_INTERVAL_MS);

				if (!aborted) {
					await abortPromise;
				}
			} finally {
				disconnect();
				await writeChain;
				releaseSlot();
			}
		});
	});
}
