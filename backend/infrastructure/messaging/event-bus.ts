import type amqp from 'amqplib';
import type { SwarmEvents } from '../../domain/events.js';
import type { SwarmEventBus } from '../../domain/ports/event-bus.js';
import { createLogger } from '../resilience/logger.js';
import { RabbitMQConnection } from './connection.js';

const logger = createLogger('RabbitMQEventBus');

/**
 * RabbitMQ-backed event bus.
 *
 * Uses a topic exchange per task so each swarm run is isolated.
 * Every subscriber (agent, SSE stream, etc.) gets its own exclusive
 * auto-delete queue, meaning events fan out to all listeners in real-time.
 *
 * Channel recovery is delegated to a per-task RabbitMQConnection.
 */
export class RabbitMQEventBus implements SwarmEventBus {
	private conn: RabbitMQConnection;
	private exchange: string;
	private closed = false;
	private closePromise: Promise<void> | null = null;

	get isClosed(): boolean {
		return this.closed || this.conn.isClosed;
	}

	// Track both pending and active subscriptions so off()/close() racing with on() cleans up cleanly
	private handlers = new Map<
		string, // handler identity key (event + handler ref)
		{ queue?: string; consumerTag?: string; cancelled: boolean; token: symbol }
	>();
	private closeListeners = new Set<() => void>();
	private handlerId = 0;
	private handlerRefMap = new WeakMap<object, number>();

	private constructor(conn: RabbitMQConnection, exchange: string) {
		this.conn = conn;
		this.exchange = exchange;
	}

	private get pubChannel(): amqp.ConfirmChannel | undefined {
		return this.conn.getChannel('eventbus:pub') as amqp.ConfirmChannel | undefined;
	}

	private get subChannel(): amqp.Channel | undefined {
		return this.conn.getChannel('eventbus:sub');
	}

	private notifyCloseListeners(): void {
		for (const listener of this.closeListeners) {
			try {
				listener();
			} catch {
				// Best-effort notification
			}
		}
		this.closeListeners.clear();
	}

	onClose(listener: () => void): () => void {
		if (this.isClosed) {
			listener();
			return () => {};
		}
		this.closeListeners.add(listener);
		return () => {
			this.closeListeners.delete(listener);
		};
	}

	// ── Factory ──────────────────────────────────────────────────────────────

	/**
	 * Connect to RabbitMQ and create the exchange for this task.
	 * Each task gets its own RabbitMQConnection (lightweight — task-scoped lifecycle).
	 */
	static async create(url: string, taskId: string): Promise<RabbitMQEventBus> {
		const exchange = `swarm.${taskId}`;
		const conn = await RabbitMQConnection.connect(url, logger);
		const bus = new RabbitMQEventBus(conn, exchange);

		try {
			const assertExchange = async (ch: amqp.Channel | amqp.ConfirmChannel) => {
				await ch.assertExchange(exchange, 'topic', { durable: false, autoDelete: true });
			};

			const dropSubscriptionsAndNotify = (reason: string) => {
				// Existing subscriptions are lost on channel recovery or permanent loss — clear
				// stale entries and notify listeners (e.g. SSE streams) so they can fall back immediately.
				const lostCount = bus.handlers.size;
				for (const entry of bus.handlers.values()) {
					entry.cancelled = true;
				}
				bus.handlers.clear();
				if (lostCount > 0) {
					logger.warn(`EventBus sub channel ${reason} — ${lostCount} subscription(s) lost, clients must reconnect`);
				}
				bus.notifyCloseListeners();
			};

			await conn.createChannel('eventbus:pub', {
				confirm: true,
				setup: assertExchange,
				onRecoveryFailed: () => {
					logger.warn('EventBus pub channel recovery failed — closing event bus');
					void bus.close().catch(() => {});
				},
			});

			await conn.createChannel('eventbus:sub', {
				onRecovered: () => dropSubscriptionsAndNotify('recovered'),
				onRecoveryFailed: () => {
					dropSubscriptionsAndNotify('recovery failed');
					void bus.close().catch(() => {});
				},
			});

			return bus;
		} catch (err) {
			await conn.close().catch(() => {});
			throw err;
		}
	}

	// ── Pub/Sub ──────────────────────────────────────────────────────────────

	emit<K extends keyof SwarmEvents>(event: K, data: SwarmEvents[K]): void {
		if (this.isClosed) return;
		const pub = this.pubChannel;
		if (!pub) return;
		try {
			const payload = Buffer.from(JSON.stringify(data));
			pub.publish(this.exchange, event as string, payload);
			// Fire-and-forget: this is an ephemeral event bus (non-durable exchange,
			// auto-delete queues), so message loss is tolerable. ConfirmChannel is
			// used to detect hard broker errors (channel-level nacks surface as
			// channel 'error' events), but we do NOT call waitForConfirms() per
			// publish — doing so batches all pending confirms, causing false warnings
			// under concurrent emits.
		} catch (err) {
			logger.warn('Failed to emit event (channel may be closed)', {
				event: event as string,
				exchange: this.exchange,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	async on<K extends keyof SwarmEvents>(event: K, handler: (data: SwarmEvents[K]) => void): Promise<void> {
		if (this.isClosed) return;

		const sub = this.subChannel;
		if (!sub) {
			throw new Error('RabbitMQ subscription channel is not available');
		}

		// Assign a stable id to this handler so we can find it in off()
		let id = this.handlerRefMap.get(handler);
		if (id === undefined) {
			id = this.handlerId++;
			this.handlerRefMap.set(handler, id);
		}
		const key = `${event as string}::${id}`;
		const existing = this.handlers.get(key);
		if (existing) {
			existing.cancelled = true;
		}
		const token = Symbol();
		const entry: { queue?: string; consumerTag?: string; cancelled: boolean; token: symbol } = {
			cancelled: false,
			token,
		};
		this.handlers.set(key, entry);

		const cleanupPending = async (ch: amqp.Channel | undefined, queue?: string, consumerTag?: string) => {
			if (this.handlers.get(key)?.token === token) {
				this.handlers.delete(key);
			}
			// Only issue cancel/deleteQueue on the channel that declared the exclusive queue;
			// RabbitMQ auto-deletes exclusive queues when their owning connection closes,
			// and calling deleteQueue from a newly recovered connection risks 405 RESOURCE_LOCKED.
			if (this.conn.isClosed || !ch || ch !== sub) return;
			if (consumerTag) {
				await ch.cancel(consumerTag).catch((err) =>
					logger.warn('Failed to cancel orphaned consumer during on() cleanup', {
						event: event as string,
						consumerTag,
						error: err instanceof Error ? err.message : String(err),
					}),
				);
			}
			if (queue) {
				await ch.deleteQueue(queue).catch((err) =>
					logger.warn('Failed to delete orphaned queue during on() cleanup', {
						event: event as string,
						queue,
						error: err instanceof Error ? err.message : String(err),
					}),
				);
			}
		};

		try {
			const { queue } = await sub.assertQueue('', {
				exclusive: true,
				autoDelete: true,
			});
			if (entry.cancelled || this.isClosed) {
				await cleanupPending(this.subChannel, queue);
				return;
			}
			entry.queue = queue;

			await sub.bindQueue(queue, this.exchange, event as string);
			if (entry.cancelled || this.isClosed) {
				await cleanupPending(this.subChannel, queue);
				return;
			}

			const { consumerTag } = await sub.consume(
				queue,
				(msg) => {
					if (!msg || entry.cancelled || this.isClosed) return;
					try {
						const parsed = JSON.parse(msg.content.toString());
						handler(parsed);
					} catch (parseErr) {
						logger.warn('Failed to parse event message', {
							event: event as string,
							error: parseErr instanceof Error ? parseErr.message : String(parseErr),
						});
					}
				},
				{ noAck: true },
			);
			if (entry.cancelled || this.isClosed) {
				await cleanupPending(this.subChannel, queue, consumerTag);
				return;
			}

			entry.consumerTag = consumerTag;
		} catch (err) {
			await cleanupPending(this.subChannel, entry.queue, entry.consumerTag);
			// Exchange may have been deleted (404) if the task already completed.
			// This is expected when SSE reconnects to a finished task.
			logger.warn('Failed to set up event subscription (exchange may be gone)', {
				event: event as string,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	off<K extends keyof SwarmEvents>(event: K, handler: (data: SwarmEvents[K]) => void): void {
		const id = this.handlerRefMap.get(handler);
		if (id === undefined) return;

		const key = `${event as string}::${id}`;
		const entry = this.handlers.get(key);
		if (!entry) return;

		entry.cancelled = true;
		this.handlers.delete(key);
		if (this.isClosed || !entry.consumerTag) return;
		const sub = this.subChannel;
		if (!sub) return;
		const { consumerTag } = entry;
		void sub.cancel(consumerTag).catch((err) =>
			logger.warn('Failed to cancel consumer during off()', {
				event: event as string,
				consumerTag,
				error: err instanceof Error ? err.message : String(err),
			}),
		);
	}

	/** Gracefully shut down channels and connection. */
	close(): Promise<void> {
		if (this.closePromise) return this.closePromise;
		this.closed = true;
		this.notifyCloseListeners();

		const activeEntries: Array<[string, string]> = [];
		for (const [key, entry] of this.handlers.entries()) {
			entry.cancelled = true;
			if (entry.consumerTag) {
				activeEntries.push([key, entry.consumerTag]);
			}
		}
		this.handlers.clear();

		this.closePromise = (async () => {
			// Cancel all active consumers in parallel
			try {
				const sub = this.subChannel;
				if (sub && activeEntries.length > 0) {
					await Promise.allSettled(
						activeEntries.map(async ([key, consumerTag]) => {
							try {
								await sub.cancel(consumerTag);
							} catch (err) {
								logger.warn('Cleanup: failed to cancel consumer', {
									key,
									error: err instanceof Error ? err.message : String(err),
								});
							}
						}),
					);
				}
			} finally {
				// Exchange is autoDelete: true — it will be removed by the broker when
				// the last queue unbinds (which happens after consumer cancel above).
				// Explicit deleteExchange is unnecessary and can 404 in a race.
				await this.conn.close();
			}
		})();

		return this.closePromise;
	}
}
