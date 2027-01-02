// ── Shared RabbitMQ Connection Manager ──────────────────────────────────────
// Single connection with auto-recovering channels. Used by both TaskQueue and
// RabbitMQEventBus to eliminate duplicated recovery boilerplate.

import type { EventEmitter } from 'node:events';
import amqp from 'amqplib';
import type { Logger } from '../../domain/ports/logger.js';

const noopErrorHandler = () => {};

interface ManagedChannelEntry {
	name: string;
	confirm: boolean;
	channel: amqp.Channel | amqp.ConfirmChannel | undefined;
	recoveryToken: symbol | null;
	onRecovered?: (ch: amqp.Channel | amqp.ConfirmChannel) => void | Promise<void>;
	onRecoveryFailed?: () => void;
	setup?: (ch: amqp.Channel | amqp.ConfirmChannel) => Promise<void>;
}

/**
 * Manages a single RabbitMQ connection with automatic channel recovery.
 *
 * Channels created via `createChannel()` are monitored for unexpected closure.
 * On close, the manager recreates the channel (with exponential backoff) and
 * calls the optional `onRecovered` callback so the consumer can re-bind.
 *
 * On full connection loss, all channels are recreated after reconnecting.
 */
export class RabbitMQConnection {
	private connection: amqp.ChannelModel;
	private url: string;
	private logger: Logger;
	private closed = false;
	private reconnecting = false;

	private managedChannels: ManagedChannelEntry[] = [];

	private constructor(connection: amqp.ChannelModel, url: string, logger: Logger) {
		this.connection = connection;
		this.url = url;
		this.logger = logger;
		this.attachConnectionHandlers(connection);
	}

	get isClosed(): boolean {
		return this.closed;
	}

	// ── Factory ──────────────────────────────────────────────────────────────

	static async connect(url: string, logger: Logger, maxRetries = 5): Promise<RabbitMQConnection> {
		const baseDelay = 1000;
		let lastError: unknown;

		for (let attempt = 1; attempt <= maxRetries; attempt++) {
			try {
				const connection = await amqp.connect(url);
				if (attempt > 1) {
					logger.info(`Connected to RabbitMQ after ${attempt} attempts`);
				}
				return new RabbitMQConnection(connection, url, logger);
			} catch (err) {
				lastError = err;
				if (attempt < maxRetries) {
					const delay = baseDelay * 2 ** (attempt - 1);
					logger.warn(`RabbitMQ connection attempt ${attempt}/${maxRetries} failed, retrying in ${delay}ms`, {
						error: err instanceof Error ? err.message : String(err),
					});
					await new Promise((r) => setTimeout(r, delay));
				}
			}
		}

		logger.error('Failed to connect to RabbitMQ after all retries', lastError);
		throw lastError;
	}

	// ── Channel Creation ─────────────────────────────────────────────────────

	/**
	 * Create a managed channel that auto-recovers on unexpected closure.
	 *
	 * @param name   - Human-readable label for logging
	 * @param opts.confirm - Use publisher confirms (ConfirmChannel)
	 * @param opts.setup   - Called after channel creation (and re-creation).
	 *                       Use for exchange/queue assertions.
	 * @param opts.onRecovered - Called after a channel is recreated.
	 *                           Use to re-bind consumers.
	 */
	async createChannel(
		name: string,
		opts?: {
			confirm?: boolean;
			setup?: (ch: amqp.Channel | amqp.ConfirmChannel) => Promise<void>;
			onRecovered?: (ch: amqp.Channel | amqp.ConfirmChannel) => void | Promise<void>;
			onRecoveryFailed?: () => void;
		},
	): Promise<amqp.Channel | amqp.ConfirmChannel> {
		const confirm = opts?.confirm ?? false;
		const ch = confirm ? await this.connection.createConfirmChannel() : await this.connection.createChannel();
		const onTempError = this.attachTempChannelErrorHandler(name, ch);

		try {
			if (opts?.setup) await opts.setup(ch);
		} catch (err) {
			await this.closeChannelQuietly(ch);
			throw err;
		}

		const entry: ManagedChannelEntry = {
			name,
			confirm,
			channel: ch,
			recoveryToken: null,
			onRecovered: opts?.onRecovered,
			onRecoveryFailed: opts?.onRecoveryFailed,
			setup: opts?.setup,
		};
		this.managedChannels.push(entry);
		this.attachChannelHandlers(entry, ch);
		ch.off('error', onTempError);

		return ch;
	}

	private attachTempChannelErrorHandler(name: string, ch: amqp.Channel | amqp.ConfirmChannel): (err: unknown) => void {
		// amqplib emits 'error' on channel-level protocol failures before rejecting promises.
		const onTempError = (err: unknown) => {
			this.logger.warn(`RabbitMQ channel [${name}] setup error`, {
				error: err instanceof Error ? err.message : String(err),
			});
		};
		ch.on('error', onTempError);
		return onTempError;
	}

	private silenceEmitter(emitter: EventEmitter): void {
		emitter.removeAllListeners('error');
		emitter.removeAllListeners('close');
		// Retain a no-op listener so async errors emitted during teardown cannot crash Node.
		emitter.on('error', noopErrorHandler);
	}

	private notifyRecoveryFailed(entry: ManagedChannelEntry): void {
		try {
			entry.onRecoveryFailed?.();
		} catch (err) {
			this.logger.warn(`Channel [${entry.name}] onRecoveryFailed handler threw`, {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	private cancelChannelRecoveries(): void {
		for (const entry of this.managedChannels) {
			entry.recoveryToken = null;
		}
	}

	private async closeChannelQuietly(ch: amqp.Channel | amqp.ConfirmChannel): Promise<void> {
		this.silenceEmitter(ch);
		await ch.close().catch(() => {});
	}

	/** Get the current channel instance by name (may change after recovery). */
	getChannel(name: string): (amqp.Channel | amqp.ConfirmChannel) | undefined {
		return this.managedChannels.find((e) => e.name === name)?.channel;
	}

	// ── Error Handling ───────────────────────────────────────────────────────

	private attachConnectionHandlers(connection: amqp.ChannelModel): void {
		connection.on('error', (err) => {
			this.logger.warn('RabbitMQ connection error', {
				error: err instanceof Error ? err.message : String(err),
			});
		});
		connection.on('close', () => {
			if (!this.closed && !this.reconnecting) {
				this.reconnecting = true;
				this.logger.warn('RabbitMQ connection closed unexpectedly, reconnecting');
				void this.reconnect();
			}
		});
	}

	private attachChannelHandlers(entry: ManagedChannelEntry, ch: amqp.Channel | amqp.ConfirmChannel): void {
		ch.on('error', (err) => {
			this.logger.warn(`RabbitMQ channel [${entry.name}] error`, {
				error: err instanceof Error ? err.message : String(err),
			});
		});
		ch.on('close', () => {
			if (entry.channel !== ch) return;
			entry.channel = undefined;
			if (this.closed || this.reconnecting || entry.recoveryToken !== null) return;
			this.logger.warn(`RabbitMQ channel [${entry.name}] closed, recovering`);
			void this.recoverChannel(entry);
		});
	}

	// ── Recovery ─────────────────────────────────────────────────────────────

	private async recoverChannel(entry: ManagedChannelEntry): Promise<void> {
		if (this.closed || this.reconnecting || entry.recoveryToken !== null) return;
		const token = Symbol();
		const isSuperseded = () => this.closed || this.reconnecting || entry.recoveryToken !== token;
		entry.recoveryToken = token;

		const maxRetries = 5;
		const baseDelay = 1000;

		try {
			for (let attempt = 1; attempt <= maxRetries; attempt++) {
				if (isSuperseded()) return;
				let ch: amqp.Channel | amqp.ConfirmChannel | undefined;
				let closedDuringRecovery = false;
				const onTempClose = () => {
					closedDuringRecovery = true;
				};

				try {
					ch = entry.confirm ? await this.connection.createConfirmChannel() : await this.connection.createChannel();
					if (isSuperseded()) {
						await this.closeChannelQuietly(ch);
						return;
					}

					const onTempError = this.attachTempChannelErrorHandler(entry.name, ch);
					ch.once('close', onTempClose);

					if (entry.setup) await entry.setup(ch);

					if (isSuperseded()) {
						await this.closeChannelQuietly(ch);
						return;
					}

					if (closedDuringRecovery) {
						throw new Error(`Channel "${entry.name}" closed during recovery`);
					}

					entry.channel = ch;
					this.attachChannelHandlers(entry, ch);
					ch.off('error', onTempError);

					if (entry.onRecovered) await entry.onRecovered(ch);

					if (isSuperseded()) {
						if (entry.channel === ch) {
							entry.channel = undefined;
						}
						await this.closeChannelQuietly(ch);
						return;
					}

					if (closedDuringRecovery || entry.channel !== ch) {
						throw new Error(`Channel "${entry.name}" closed during recovery`);
					}

					ch.off('close', onTempClose);
					this.logger.info(`RabbitMQ channel [${entry.name}] recovered`);
					return;
				} catch (err) {
					if (ch) {
						if (entry.channel === ch) {
							entry.channel = undefined;
						}
						await this.closeChannelQuietly(ch);
					}
					if (isSuperseded()) return;
					if (attempt < maxRetries) {
						const delay = baseDelay * 2 ** (attempt - 1);
						this.logger.warn(
							`Channel [${entry.name}] recovery attempt ${attempt}/${maxRetries} failed, retrying in ${delay}ms`,
							{ error: err instanceof Error ? err.message : String(err) },
						);
						await new Promise((r) => setTimeout(r, delay));
					}
				}
			}

			if (!isSuperseded()) {
				entry.channel = undefined;
				this.logger.error(`Failed to recover channel [${entry.name}] after all retries`);
				this.notifyRecoveryFailed(entry);
			}
		} finally {
			if (entry.recoveryToken === token) {
				entry.recoveryToken = null;
			}
		}
	}

	private async reconnect(): Promise<void> {
		const maxRetries = 5;
		const baseDelay = 2000;

		this.cancelChannelRecoveries();

		try {
			for (let attempt = 1; attempt <= maxRetries; attempt++) {
				if (this.closed) return;
				let newConnection: amqp.ChannelModel | undefined;
				let closedDuringReconnect = false;
				const onTempConnClose = () => {
					closedDuringReconnect = true;
				};
				const createdChannels: Array<{
					entry: ManagedChannelEntry;
					ch: amqp.Channel | amqp.ConfirmChannel;
					onTempError: (err: unknown) => void;
					onTempClose: () => void;
					closed: boolean;
				}> = [];

				const assertReconnectHealthy = (requireInstalled: boolean) => {
					if (closedDuringReconnect || (requireInstalled && this.connection !== newConnection)) {
						throw new Error('RabbitMQ connection closed during reconnect');
					}
					for (const created of createdChannels) {
						if (created.closed || (requireInstalled && created.entry.channel !== created.ch)) {
							throw new Error(`Channel "${created.entry.name}" closed during reconnect`);
						}
					}
				};

				const detachTempCloseListeners = () => {
					newConnection?.off('close', onTempConnClose);
					for (const created of createdChannels) {
						created.ch.off('close', created.onTempClose);
					}
				};

				try {
					newConnection = await amqp.connect(this.url);
					// Attach temporary listeners so async errors or early closes during setup/recovery are caught.
					const onTempConnError = (err: unknown) => {
						this.logger.warn('RabbitMQ reconnect attempt connection error', {
							error: err instanceof Error ? err.message : String(err),
						});
					};
					newConnection.on('error', onTempConnError);
					newConnection.once('close', onTempConnClose);

					if (this.closed) {
						this.silenceEmitter(newConnection);
						await newConnection.close().catch(() => {});
						return;
					}

					// Create and assert topology on all managed channels before committing this.connection
					// so failed setup closes the new socket cleanly instead of leaking TCP connections.
					for (const entry of this.managedChannels) {
						const ch = entry.confirm ? await newConnection.createConfirmChannel() : await newConnection.createChannel();
						const onTempError = this.attachTempChannelErrorHandler(entry.name, ch);
						const item = {
							entry,
							ch,
							onTempError,
							onTempClose: () => {
								item.closed = true;
							},
							closed: false,
						};
						ch.once('close', item.onTempClose);
						createdChannels.push(item);

						if (entry.setup) await entry.setup(ch);

						if (this.closed) break;
						assertReconnectHealthy(false);
					}

					if (this.closed) {
						for (const { ch } of createdChannels) {
							this.silenceEmitter(ch);
						}
						this.silenceEmitter(newConnection);
						await newConnection.close().catch(() => {});
						return;
					}

					assertReconnectHealthy(false);

					const previousConnection = this.connection;
					this.silenceEmitter(previousConnection);

					this.connection = newConnection;
					this.attachConnectionHandlers(newConnection);
					newConnection.off('error', onTempConnError);

					this.cancelChannelRecoveries();
					for (const { entry, ch, onTempError } of createdChannels) {
						entry.channel = ch;
						this.attachChannelHandlers(entry, ch);
						ch.off('error', onTempError);
					}

					for (const { entry, ch } of createdChannels) {
						if (entry.onRecovered) await entry.onRecovered(ch);
						if (this.closed) {
							detachTempCloseListeners();
							return;
						}
						assertReconnectHealthy(true);
					}

					assertReconnectHealthy(true);
					detachTempCloseListeners();

					this.logger.info(
						`RabbitMQ reconnected after ${attempt} attempt(s), ${this.managedChannels.length} channels restored`,
					);
					return;
				} catch (err) {
					if (newConnection) {
						for (const { entry, ch } of createdChannels) {
							this.silenceEmitter(ch);
							if (entry.channel === ch) {
								entry.channel = undefined;
							}
						}
						this.silenceEmitter(newConnection);
						await newConnection.close().catch(() => {});
					}
					if (this.closed) return;
					if (attempt < maxRetries) {
						const delay = baseDelay * 2 ** (attempt - 1);
						this.logger.warn(`Reconnect attempt ${attempt}/${maxRetries} failed, retrying in ${delay}ms`, {
							error: err instanceof Error ? err.message : String(err),
						});
						await new Promise((r) => setTimeout(r, delay));
					}
				}
			}

			if (this.closed) return;
			for (const entry of this.managedChannels) {
				entry.channel = undefined;
			}
			this.logger.error('RabbitMQ failed to reconnect after all retries');
			this.closed = true;
			for (const entry of this.managedChannels) {
				this.notifyRecoveryFailed(entry);
			}
		} finally {
			this.reconnecting = false;
		}
	}

	// ── Lifecycle ────────────────────────────────────────────────────────────

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		this.cancelChannelRecoveries();

		for (const entry of this.managedChannels) {
			if (!entry.channel) continue;
			await entry.channel.close().catch((err) =>
				this.logger.warn(`Failed to close channel [${entry.name}]`, {
					error: err instanceof Error ? err.message : String(err),
				}),
			);
		}
		this.managedChannels = [];

		await this.connection.close().catch((err) =>
			this.logger.warn('Failed to close RabbitMQ connection', {
				error: err instanceof Error ? err.message : String(err),
			}),
		);
	}
}
