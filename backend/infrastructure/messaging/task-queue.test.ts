import { EventEmitter } from 'node:events';
import type amqp from 'amqplib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../domain/ports/logger.js';
import { RabbitMQConnection } from './connection.js';
import { TaskQueue } from './task-queue.js';

const mockAmqpConnect = vi.fn();

vi.mock('amqplib', () => ({
	default: {
		connect: (...args: unknown[]) => mockAmqpConnect(...args),
	},
}));

vi.mock('../env.js', () => ({
	getEnv: () => ({
		TASK_QUEUE_PREFETCH: 3,
		TASK_QUEUE_MAX_RETRIES: 3,
		TASK_QUEUE_RETRY_DELAYS: [5000, 30000, 120000],
	}),
}));

function makeLogger(): Logger {
	return {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};
}

function makeConsumeMessage(body: string, headers: Record<string, unknown> = {}): amqp.ConsumeMessage {
	return {
		content: Buffer.from(body),
		fields: {
			deliveryTag: 1,
			redelivered: false,
			exchange: 'swarm.tasks.exchange',
			routingKey: 'task',
			consumerTag: 'ctag-1',
		},
		properties: {
			headers,
		},
	} as unknown as amqp.ConsumeMessage;
}

function createDeferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (err: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function makeConsumerChannelMock(tag = 'ctag-1') {
	let consumeCallback: ((msg: amqp.ConsumeMessage | null) => Promise<void> | void) | undefined;
	const channel = {
		assertExchange: vi.fn().mockResolvedValue(undefined),
		assertQueue: vi.fn().mockResolvedValue(undefined),
		bindQueue: vi.fn().mockResolvedValue(undefined),
		prefetch: vi.fn().mockResolvedValue(undefined),
		consume: vi.fn(async (_queue: string, cb: (msg: amqp.ConsumeMessage | null) => Promise<void> | void) => {
			consumeCallback = cb;
			return { consumerTag: tag };
		}),
		ack: vi.fn(),
		nack: vi.fn(),
	};

	return {
		channel,
		deliver: async (msg: amqp.ConsumeMessage | null) => {
			if (!consumeCallback) throw new Error('Consumer not started');
			await consumeCallback(msg);
		},
	};
}

function setupTaskQueueMock() {
	const pubChannel = {
		assertExchange: vi.fn().mockResolvedValue(undefined),
		assertQueue: vi.fn().mockResolvedValue(undefined),
		bindQueue: vi.fn().mockResolvedValue(undefined),
		publish: vi.fn().mockReturnValue(true),
		waitForConfirms: vi.fn().mockResolvedValue(undefined),
	};

	const initialCons = makeConsumerChannelMock('ctag-1');
	let currentConsChannel = initialCons.channel;
	let onConsRecovered: ((ch: unknown) => Promise<void> | void) | undefined;

	const mockConn = {
		createChannel: vi.fn(
			async (
				name: string,
				opts?: { setup?: (ch: unknown) => Promise<void>; onRecovered?: (ch: unknown) => Promise<void> | void },
			) => {
				if (name === 'taskqueue:pub') {
					await opts?.setup?.(pubChannel);
					return pubChannel;
				}
				onConsRecovered = opts?.onRecovered;
				await opts?.setup?.(currentConsChannel);
				return currentConsChannel;
			},
		),
		getChannel: vi.fn((name: string) => (name === 'taskqueue:pub' ? pubChannel : currentConsChannel)),
		close: vi.fn().mockResolvedValue(undefined),
	} as unknown as RabbitMQConnection;

	const logger = makeLogger();

	return {
		pubChannel,
		consChannel: initialCons.channel,
		mockConn,
		logger,
		deliver: initialCons.deliver,
		recoverConsumerChannel: async (tag = 'ctag-2') => {
			const next = makeConsumerChannelMock(tag);
			currentConsChannel = next.channel;
			await onConsRecovered?.(next.channel);
			return next;
		},
	};
}

class FakeChannel extends EventEmitter {
	close = vi.fn().mockResolvedValue(undefined);
}

class FakeConnection extends EventEmitter {
	createChannel = vi.fn();
	createConfirmChannel = vi.fn();
	close = vi.fn().mockResolvedValue(undefined);
}

describe('TaskQueue', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('acks and discards malformed JSON, null, {}, and incomplete envelopes without calling handler', async () => {
		const { mockConn, consChannel, pubChannel, logger, deliver } = setupTaskQueueMock();
		const queue = await TaskQueue.create(mockConn, logger);
		const handler = vi.fn().mockResolvedValue(undefined);
		const onRetry = vi.fn().mockResolvedValue(undefined);
		const onDeadLetter = vi.fn().mockResolvedValue(undefined);

		await queue.startConsuming(handler, { onRetry, onDeadLetter });

		const badPayloads = [
			'{not-valid-json',
			'null',
			'{}',
			JSON.stringify({ taskId: '', prompt: 'Analyze', title: 'T' }),
			JSON.stringify({ taskId: 'task-1', prompt: '', title: 'T' }),
			JSON.stringify({ taskId: 'task-1', prompt: 'Analyze' }),
		];

		for (const payload of badPayloads) {
			const msg = makeConsumeMessage(payload);
			await expect(deliver(msg)).resolves.toBeUndefined();
			expect(consChannel.ack).toHaveBeenCalledWith(msg);
		}

		expect(handler).not.toHaveBeenCalled();
		expect(pubChannel.publish).not.toHaveBeenCalled();
		expect(consChannel.nack).not.toHaveBeenCalled();
		expect(onRetry).not.toHaveBeenCalled();
		expect(onDeadLetter).not.toHaveBeenCalled();
	});

	it('does not invoke handleFailure or schedule retries when ack() throws after handler resolves', async () => {
		const { mockConn, consChannel, pubChannel, logger, deliver } = setupTaskQueueMock();
		const queue = await TaskQueue.create(mockConn, logger);
		const handler = vi.fn().mockResolvedValue(undefined);
		const onRetry = vi.fn().mockResolvedValue(undefined);
		const onDeadLetter = vi.fn().mockResolvedValue(undefined);

		consChannel.ack.mockImplementationOnce(() => {
			throw new Error('Channel closed');
		});

		await queue.startConsuming(handler, { onRetry, onDeadLetter });

		const msg = makeConsumeMessage(JSON.stringify({ taskId: 'task-1', prompt: 'Analyze Acme', title: 'Acme' }));
		await expect(deliver(msg)).resolves.toBeUndefined();

		expect(handler).toHaveBeenCalledTimes(1);
		expect(consChannel.ack).toHaveBeenCalledWith(msg);
		expect(pubChannel.publish).not.toHaveBeenCalled();
		expect(consChannel.nack).not.toHaveBeenCalled();
		expect(onRetry).not.toHaveBeenCalled();
		expect(onDeadLetter).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('Failed to ack message'),
			expect.objectContaining({ taskId: 'task-1' }),
		);
	});

	it('still calls nack() cleanly when onRetry throws and retry publish fails', async () => {
		const { mockConn, consChannel, pubChannel, logger, deliver } = setupTaskQueueMock();
		const queue = await TaskQueue.create(mockConn, logger);
		const handler = vi.fn().mockRejectedValue(new Error('worker failure'));
		const onRetry = vi.fn().mockRejectedValue(new Error('DB connection lost'));
		pubChannel.waitForConfirms.mockRejectedValueOnce(new Error('broker timeout'));

		await queue.startConsuming(handler, { onRetry });

		const msg = makeConsumeMessage(JSON.stringify({ taskId: 'task-retry', prompt: 'Analyze', title: 'T' }), {
			'x-retry-count': 0,
		});
		await expect(deliver(msg)).resolves.toBeUndefined();

		expect(onRetry).toHaveBeenCalledWith('task-retry', 1);
		expect(consChannel.nack).toHaveBeenCalledWith(msg, false, true);
		expect(consChannel.ack).not.toHaveBeenCalled();
		expect(logger.error).toHaveBeenCalledWith(
			'onRetry failure hook failed',
			expect.any(Error),
			expect.objectContaining({ taskId: 'task-retry', retryCount: 1 }),
		);
	});

	it('still calls nack() cleanly when onDeadLetter throws and dead-letter publish fails', async () => {
		const { mockConn, consChannel, pubChannel, logger, deliver } = setupTaskQueueMock();
		const queue = await TaskQueue.create(mockConn, logger);
		const handler = vi.fn().mockRejectedValue(new Error('permanent failure'));
		const onDeadLetter = vi.fn().mockRejectedValue(new Error('DB connection lost'));
		pubChannel.waitForConfirms.mockRejectedValueOnce(new Error('broker timeout'));

		await queue.startConsuming(handler, { onDeadLetter });

		const msg = makeConsumeMessage(JSON.stringify({ taskId: 'task-dead', prompt: 'Analyze', title: 'T' }), {
			'x-retry-count': 3,
		});
		await expect(deliver(msg)).resolves.toBeUndefined();

		expect(onDeadLetter).toHaveBeenCalledWith('task-dead', 3);
		expect(consChannel.nack).toHaveBeenCalledWith(msg, false, true);
		expect(consChannel.ack).not.toHaveBeenCalled();
		expect(logger.error).toHaveBeenCalledWith(
			'onDeadLetter failure hook failed',
			expect.any(Error),
			expect.objectContaining({ taskId: 'task-dead', retryCount: 3 }),
		);
	});

	it('swallows nack() errors without unhandled rejections when channel closes during failure handling', async () => {
		const { mockConn, consChannel, pubChannel, logger, deliver } = setupTaskQueueMock();
		const queue = await TaskQueue.create(mockConn, logger);
		const handler = vi.fn().mockRejectedValue(new Error('worker failure'));
		pubChannel.waitForConfirms.mockRejectedValueOnce(new Error('broker error'));
		consChannel.nack.mockImplementationOnce(() => {
			throw new Error('Channel already closed');
		});

		await queue.startConsuming(handler);

		const msg = makeConsumeMessage(JSON.stringify({ taskId: 'task-closed', prompt: 'Analyze', title: 'T' }));
		await expect(deliver(msg)).resolves.toBeUndefined();

		expect(consChannel.nack).toHaveBeenCalledWith(msg, false, true);
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('Failed to nack message'),
			expect.objectContaining({ taskId: 'task-closed' }),
		);
	});

	it('executes normal retry backoff and transitions to dead-letter queue after max retries', async () => {
		const { mockConn, consChannel, pubChannel, logger, deliver } = setupTaskQueueMock();
		const queue = await TaskQueue.create(mockConn, logger);
		const handler = vi.fn().mockRejectedValue(new Error('upstream 503'));
		const onRetry = vi.fn().mockResolvedValue(undefined);
		const onDeadLetter = vi.fn().mockResolvedValue(undefined);

		await queue.startConsuming(handler, { onRetry, onDeadLetter });

		const body = JSON.stringify({
			taskId: 'task-flow',
			prompt: 'Analyze Nvidia',
			title: 'Nvidia DD',
			selectedAgents: ['financial'],
		});

		// Attempt 0 -> retry 1 (5000ms)
		const msg0 = makeConsumeMessage(body, { 'x-retry-count': 0 });
		await deliver(msg0);
		expect(onRetry).toHaveBeenCalledWith('task-flow', 1);
		expect(pubChannel.publish).toHaveBeenCalledWith(
			'swarm.tasks.retry-exchange',
			'retry',
			msg0.content,
			expect.objectContaining({
				persistent: true,
				headers: { 'x-retry-count': 1 },
				expiration: '5000',
			}),
		);
		expect(consChannel.ack).toHaveBeenCalledWith(msg0);

		// Attempt 1 -> retry 2 (30000ms)
		const msg1 = makeConsumeMessage(body, { 'x-retry-count': 1 });
		await deliver(msg1);
		expect(onRetry).toHaveBeenCalledWith('task-flow', 2);
		expect(pubChannel.publish).toHaveBeenCalledWith(
			'swarm.tasks.retry-exchange',
			'retry',
			msg1.content,
			expect.objectContaining({
				headers: { 'x-retry-count': 2 },
				expiration: '30000',
			}),
		);
		expect(consChannel.ack).toHaveBeenCalledWith(msg1);

		// Attempt 3 (maxRetries reached) -> dead-letter queue
		const msg3 = makeConsumeMessage(body, { 'x-retry-count': 3 });
		await deliver(msg3);
		expect(onDeadLetter).toHaveBeenCalledWith('task-flow', 3);
		expect(pubChannel.publish).toHaveBeenCalledWith(
			'swarm.tasks.dead-exchange',
			'dead',
			msg3.content,
			expect.objectContaining({
				persistent: true,
				headers: {
					'x-retry-count': 3,
					'x-final-error': 'upstream 503',
				},
			}),
		);
		expect(consChannel.ack).toHaveBeenCalledWith(msg3);
		expect(consChannel.nack).not.toHaveBeenCalled();
	});

	it('acks on the delivering channel when recovery swaps consumer channels mid-flight', async () => {
		const {
			mockConn,
			consChannel: ch1,
			pubChannel,
			logger,
			deliver: deliverCh1,
			recoverConsumerChannel,
		} = setupTaskQueueMock();
		const queue = await TaskQueue.create(mockConn, logger);
		const inFlight = createDeferred<void>();
		const handler = vi
			.fn()
			.mockImplementationOnce(() => inFlight.promise)
			.mockResolvedValue(undefined);
		const onRetry = vi.fn().mockResolvedValue(undefined);
		const onDeadLetter = vi.fn().mockResolvedValue(undefined);

		await queue.startConsuming(handler, { onRetry, onDeadLetter });

		const msg1 = makeConsumeMessage(JSON.stringify({ taskId: 'task-inflight', prompt: 'Analyze', title: 'T' }));
		const delivery1 = deliverCh1(msg1);

		// Simulate ch1 closing and recovering to ch2 while msg1's handler is still running.
		ch1.ack.mockImplementationOnce(() => {
			throw new Error('Channel closed');
		});
		const { channel: ch2, deliver: deliverCh2 } = await recoverConsumerChannel();

		inFlight.resolve();
		await expect(delivery1).resolves.toBeUndefined();

		expect(ch1.ack).toHaveBeenCalledTimes(1);
		expect(ch1.ack).toHaveBeenCalledWith(msg1);
		expect(ch2.ack).not.toHaveBeenCalled();
		expect(ch2.nack).not.toHaveBeenCalled();
		expect(pubChannel.publish).not.toHaveBeenCalled();
		expect(onRetry).not.toHaveBeenCalled();
		expect(onDeadLetter).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('Failed to ack message'),
			expect.objectContaining({ taskId: 'task-inflight' }),
		);

		// Subsequent deliveries on ch2 ack cleanly on ch2 without touching ch1.
		const msg2 = makeConsumeMessage(JSON.stringify({ taskId: 'task-after-recovery', prompt: 'Analyze', title: 'T' }));
		await deliverCh2(msg2);
		expect(ch2.ack).toHaveBeenCalledTimes(1);
		expect(ch2.ack).toHaveBeenCalledWith(msg2);
		expect(ch1.ack).toHaveBeenCalledTimes(1);
	});

	it('nacks on the delivering channel when handler and retry publish fail after mid-flight recovery', async () => {
		const {
			mockConn,
			consChannel: ch1,
			pubChannel,
			logger,
			deliver: deliverCh1,
			recoverConsumerChannel,
		} = setupTaskQueueMock();
		const queue = await TaskQueue.create(mockConn, logger);
		const inFlight = createDeferred<void>();
		const handler = vi.fn().mockImplementationOnce(() => inFlight.promise);
		pubChannel.waitForConfirms.mockRejectedValueOnce(new Error('broker timeout'));

		await queue.startConsuming(handler);

		const msg1 = makeConsumeMessage(JSON.stringify({ taskId: 'task-fail-inflight', prompt: 'Analyze', title: 'T' }));
		const delivery1 = deliverCh1(msg1);

		const { channel: ch2 } = await recoverConsumerChannel();

		inFlight.reject(new Error('worker failed'));
		await expect(delivery1).resolves.toBeUndefined();

		expect(ch1.nack).toHaveBeenCalledWith(msg1, false, true);
		expect(ch2.nack).not.toHaveBeenCalled();
		expect(ch2.ack).not.toHaveBeenCalled();
	});
});

describe('RabbitMQConnection resilience', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('deduplicates concurrent channel recovery attempts and clears channel reference when retries exhaust', async () => {
		const initialConn = new FakeConnection();
		const initialChannel = new FakeChannel();
		initialConn.createChannel
			.mockResolvedValueOnce(initialChannel)
			.mockRejectedValue(new Error('channel creation failed'));
		mockAmqpConnect.mockResolvedValueOnce(initialConn);

		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('worker');

		// Emit multiple close events back-to-back to simulate concurrent channel failure notifications.
		initialChannel.emit('close');
		initialChannel.emit('close');

		await vi.runAllTimersAsync();

		// 1 initial createChannel + exactly 5 recovery retries (no duplicate recovery loop)
		expect(initialConn.createChannel).toHaveBeenCalledTimes(6);
		expect(conn.getChannel('worker')).toBeUndefined();
		expect(logger.error).toHaveBeenCalledWith('Failed to recover channel [worker] after all retries');
	});

	it('closes newly opened connection on channel setup failure during reconnect without leaking sockets', async () => {
		const initialConn = new FakeConnection();
		const initialChannel = new FakeChannel();
		initialConn.createChannel.mockResolvedValueOnce(initialChannel);

		const failedReconnectConn = new FakeConnection();
		const failedChannel = new FakeChannel();
		failedReconnectConn.createChannel.mockResolvedValueOnce(failedChannel);

		const healthyReconnectConn = new FakeConnection();
		const healthyChannel = new FakeChannel();
		healthyReconnectConn.createChannel.mockResolvedValueOnce(healthyChannel);

		mockAmqpConnect
			.mockResolvedValueOnce(initialConn)
			.mockResolvedValueOnce(failedReconnectConn)
			.mockResolvedValueOnce(healthyReconnectConn);

		const setup = vi
			.fn()
			.mockResolvedValueOnce(undefined) // initial createChannel
			.mockRejectedValueOnce(new Error('PRECONDITION_FAILED')) // reconnect attempt 1 fails setup
			.mockResolvedValueOnce(undefined); // reconnect attempt 2 succeeds

		const onRecovered = vi.fn();
		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('tasks', { setup, onRecovered });

		initialConn.emit('close');
		await vi.runAllTimersAsync();

		expect(failedReconnectConn.close).toHaveBeenCalledTimes(1);
		expect(healthyReconnectConn.close).not.toHaveBeenCalled();
		expect(conn.getChannel('tasks')).toBe(healthyChannel);
		expect(onRecovered).toHaveBeenCalledTimes(1);
		expect(onRecovered).toHaveBeenCalledWith(healthyChannel);
	});

	it('keeps temporary error listeners across multi-channel reconnect setup and swaps cleanly to permanent handlers', async () => {
		const initialConn = new FakeConnection();
		const initialPub = new FakeChannel();
		const initialCons = new FakeChannel();
		initialConn.createConfirmChannel.mockResolvedValueOnce(initialPub);
		initialConn.createChannel.mockResolvedValueOnce(initialCons);

		const reconnectedConn = new FakeConnection();
		const reconnectedPub = new FakeChannel();
		const reconnectedCons = new FakeChannel();
		reconnectedConn.createConfirmChannel.mockResolvedValueOnce(reconnectedPub);
		reconnectedConn.createChannel.mockResolvedValueOnce(reconnectedCons);

		mockAmqpConnect.mockResolvedValueOnce(initialConn).mockResolvedValueOnce(reconnectedConn);

		let observedPubListenersDuringConsSetup = 0;
		const consSetup = vi
			.fn()
			.mockResolvedValueOnce(undefined)
			.mockImplementationOnce(async () => {
				observedPubListenersDuringConsSetup = reconnectedPub.listenerCount('error');
				// Emitting an error on the already-created pub channel while cons setup awaits must not throw.
				reconnectedPub.emit('error', new Error('frame error during sibling setup'));
			});

		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('pub', { confirm: true });
		await conn.createChannel('cons', { setup: consSetup });

		initialConn.emit('close');
		await vi.runAllTimersAsync();

		expect(observedPubListenersDuringConsSetup).toBe(1);
		expect(reconnectedConn.listenerCount('error')).toBe(1);
		expect(reconnectedPub.listenerCount('error')).toBe(1);
		expect(reconnectedCons.listenerCount('error')).toBe(1);
		expect(initialConn.listenerCount('error')).toBe(1);
		expect(initialConn.listenerCount('close')).toBe(0);
		expect(conn.getChannel('pub')).toBe(reconnectedPub);
		expect(conn.getChannel('cons')).toBe(reconnectedCons);
	});

	it('retains a no-op error listener during teardown close in recoverChannel and reconnect', async () => {
		// 1. recoverChannel teardown
		const initialConn = new FakeConnection();
		const initialChA = new FakeChannel();
		const initialChB = new FakeChannel();
		const failedRecoveryCh = new FakeChannel();
		const healthyRecoveryCh = new FakeChannel();

		failedRecoveryCh.close.mockImplementationOnce(async () => {
			failedRecoveryCh.emit('error', new Error('late channel close error'));
		});

		initialConn.createChannel
			.mockResolvedValueOnce(initialChA)
			.mockResolvedValueOnce(initialChB)
			.mockResolvedValueOnce(failedRecoveryCh)
			.mockResolvedValueOnce(healthyRecoveryCh);

		const failedReconnectConn = new FakeConnection();
		const failedReconnectChA = new FakeChannel();
		const failedReconnectChB = new FakeChannel();
		failedReconnectConn.createChannel
			.mockResolvedValueOnce(failedReconnectChA)
			.mockResolvedValueOnce(failedReconnectChB);
		failedReconnectConn.close.mockImplementationOnce(async () => {
			failedReconnectChA.emit('error', new Error('chA teardown error'));
			failedReconnectChB.emit('error', new Error('chB teardown error'));
			failedReconnectConn.emit('error', new Error('conn teardown error'));
		});

		const healthyReconnectConn = new FakeConnection();
		const healthyReconnectChA = new FakeChannel();
		const healthyReconnectChB = new FakeChannel();
		healthyReconnectConn.createChannel
			.mockResolvedValueOnce(healthyReconnectChA)
			.mockResolvedValueOnce(healthyReconnectChB);

		mockAmqpConnect
			.mockResolvedValueOnce(initialConn)
			.mockResolvedValueOnce(failedReconnectConn)
			.mockResolvedValueOnce(healthyReconnectConn);

		const setupA = vi
			.fn()
			.mockResolvedValueOnce(undefined) // initial
			.mockRejectedValueOnce(new Error('recovery setup fail')) // recoverChannel attempt 1
			.mockResolvedValueOnce(undefined) // recoverChannel attempt 2
			.mockResolvedValueOnce(undefined) // reconnect attempt 1 chA succeeds
			.mockResolvedValueOnce(undefined); // reconnect attempt 2 chA succeeds

		const setupB = vi
			.fn()
			.mockResolvedValueOnce(undefined) // initial
			.mockRejectedValueOnce(new Error('reconnect chB setup fail')) // reconnect attempt 1 chB fails
			.mockResolvedValueOnce(undefined); // reconnect attempt 2 chB succeeds

		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('a', { setup: setupA });
		await conn.createChannel('b', { setup: setupB });

		// Trigger recoverChannel on channel 'a' — attempt 1 fails setup and emits 'error' during close()
		initialChA.emit('close');
		await vi.runAllTimersAsync();

		expect(failedRecoveryCh.close).toHaveBeenCalledTimes(1);
		expect(failedRecoveryCh.listenerCount('error')).toBe(1);
		expect(failedRecoveryCh.listenerCount('close')).toBe(0);
		expect(conn.getChannel('a')).toBe(healthyRecoveryCh);

		// Trigger reconnect — attempt 1 fails setup on 'b' and emits 'error' on channels + connection during close()
		initialConn.emit('close');
		await vi.runAllTimersAsync();

		expect(failedReconnectConn.close).toHaveBeenCalledTimes(1);
		expect(failedReconnectChA.listenerCount('error')).toBe(1);
		expect(failedReconnectChB.listenerCount('error')).toBe(1);
		expect(failedReconnectConn.listenerCount('error')).toBe(1);
		expect(conn.getChannel('a')).toBe(healthyReconnectChA);
		expect(conn.getChannel('b')).toBe(healthyReconnectChB);
	});

	it('retries recoverChannel() when channel emits close synchronously inside onRecovered without throwing', async () => {
		const initialConn = new FakeConnection();
		const initialCh = new FakeChannel();
		const deadRecoveryCh = new FakeChannel();
		const healthyRecoveryCh = new FakeChannel();

		initialConn.createChannel
			.mockResolvedValueOnce(initialCh)
			.mockResolvedValueOnce(deadRecoveryCh)
			.mockResolvedValueOnce(healthyRecoveryCh);
		mockAmqpConnect.mockResolvedValueOnce(initialConn);

		const onRecovered = vi.fn((ch: unknown) => {
			if (ch === deadRecoveryCh) {
				// Emit close synchronously without throwing; recoverChannel must detect and retry
				deadRecoveryCh.emit('close');
			}
		});

		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('worker', { onRecovered });

		initialCh.emit('close');
		await vi.runAllTimersAsync();

		expect(deadRecoveryCh.close).toHaveBeenCalledTimes(1);
		expect(healthyRecoveryCh.close).not.toHaveBeenCalled();
		expect(onRecovered).toHaveBeenCalledTimes(2);
		expect(onRecovered).toHaveBeenNthCalledWith(1, deadRecoveryCh);
		expect(onRecovered).toHaveBeenNthCalledWith(2, healthyRecoveryCh);
		expect(conn.getChannel('worker')).toBe(healthyRecoveryCh);
		expect(healthyRecoveryCh.listenerCount('close')).toBe(1);
	});

	it('retries reconnect() when newConnection emits close during channel setup without throwing', async () => {
		const initialConn = new FakeConnection();
		const initialCh = new FakeChannel();
		initialConn.createChannel.mockResolvedValueOnce(initialCh);

		const deadReconnectConn = new FakeConnection();
		const deadReconnectCh = new FakeChannel();
		deadReconnectConn.createChannel.mockResolvedValueOnce(deadReconnectCh);

		const healthyReconnectConn = new FakeConnection();
		const healthyReconnectCh = new FakeChannel();
		healthyReconnectConn.createChannel.mockResolvedValueOnce(healthyReconnectCh);

		mockAmqpConnect
			.mockResolvedValueOnce(initialConn)
			.mockResolvedValueOnce(deadReconnectConn)
			.mockResolvedValueOnce(healthyReconnectConn);

		const setup = vi
			.fn()
			.mockResolvedValueOnce(undefined) // initial createChannel
			.mockImplementationOnce(async () => {
				// Connection drops during channel setup without rejecting setup()
				deadReconnectConn.emit('close');
			})
			.mockResolvedValueOnce(undefined); // reconnect attempt 2 succeeds

		const onRecovered = vi.fn();
		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('tasks', { setup, onRecovered });

		initialConn.emit('close');
		await vi.runAllTimersAsync();

		expect(deadReconnectConn.close).toHaveBeenCalledTimes(1);
		expect(healthyReconnectConn.close).not.toHaveBeenCalled();
		expect(onRecovered).toHaveBeenCalledTimes(1);
		expect(onRecovered).toHaveBeenCalledWith(healthyReconnectCh);
		expect(conn.getChannel('tasks')).toBe(healthyReconnectCh);
		expect(healthyReconnectConn.listenerCount('close')).toBe(1);
		expect(healthyReconnectCh.listenerCount('close')).toBe(1);
	});

	it('retries reconnect() when newConnection or a channel emits close inside onRecovered without throwing', async () => {
		const initialConn = new FakeConnection();
		const initialCh = new FakeChannel();
		initialConn.createChannel.mockResolvedValueOnce(initialCh);

		const connClosedInCallback = new FakeConnection();
		const chFromClosedConn = new FakeChannel();
		connClosedInCallback.createChannel.mockResolvedValueOnce(chFromClosedConn);

		const connWithClosedCh = new FakeConnection();
		const chClosedInCallback = new FakeChannel();
		connWithClosedCh.createChannel.mockResolvedValueOnce(chClosedInCallback);

		const healthyReconnectConn = new FakeConnection();
		const healthyReconnectCh = new FakeChannel();
		healthyReconnectConn.createChannel.mockResolvedValueOnce(healthyReconnectCh);

		mockAmqpConnect
			.mockResolvedValueOnce(initialConn)
			.mockResolvedValueOnce(connClosedInCallback)
			.mockResolvedValueOnce(connWithClosedCh)
			.mockResolvedValueOnce(healthyReconnectConn);

		const onRecovered = vi.fn((ch: unknown) => {
			if (ch === chFromClosedConn) {
				connClosedInCallback.emit('close');
			} else if (ch === chClosedInCallback) {
				chClosedInCallback.emit('close');
			}
		});

		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('tasks', { onRecovered });

		initialConn.emit('close');
		await vi.runAllTimersAsync();

		expect(connClosedInCallback.close).toHaveBeenCalledTimes(1);
		expect(connWithClosedCh.close).toHaveBeenCalledTimes(1);
		expect(healthyReconnectConn.close).not.toHaveBeenCalled();
		expect(onRecovered).toHaveBeenCalledTimes(3);
		expect(onRecovered).toHaveBeenNthCalledWith(1, chFromClosedConn);
		expect(onRecovered).toHaveBeenNthCalledWith(2, chClosedInCallback);
		expect(onRecovered).toHaveBeenNthCalledWith(3, healthyReconnectCh);
		expect(conn.getChannel('tasks')).toBe(healthyReconnectCh);
		expect(healthyReconnectConn.listenerCount('close')).toBe(1);
		expect(healthyReconnectCh.listenerCount('close')).toBe(1);
	});

	it('cancels channel recovery started on channel close immediately before connection close without duplicating channels', async () => {
		const initialConn = new FakeConnection();
		const initialCh = new FakeChannel();
		initialConn.createChannel.mockResolvedValueOnce(initialCh).mockRejectedValue(new Error('Connection closing'));

		const reconnectedConn = new FakeConnection();
		const reconnectedCh = new FakeChannel();
		const postReconnectRecoveredCh = new FakeChannel();
		reconnectedConn.createChannel.mockResolvedValueOnce(reconnectedCh).mockResolvedValueOnce(postReconnectRecoveredCh);

		mockAmqpConnect.mockResolvedValueOnce(initialConn).mockResolvedValueOnce(reconnectedConn);

		const onRecovered = vi.fn();
		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('tasks', { onRecovered });

		// Reproduce amqplib Connection.toClosed() order: channels emit 'close' before connection emits 'close'.
		initialCh.emit('close');
		initialConn.emit('close');

		await vi.advanceTimersByTimeAsync(60_000);

		expect(onRecovered).toHaveBeenCalledTimes(1);
		expect(onRecovered).toHaveBeenCalledWith(reconnectedCh);
		expect(reconnectedConn.createChannel).toHaveBeenCalledTimes(1);
		expect(conn.getChannel('tasks')).toBe(reconnectedCh);

		// A later channel-only close must still trigger fresh recovery.
		reconnectedCh.emit('close');
		await vi.runAllTimersAsync();

		expect(reconnectedConn.createChannel).toHaveBeenCalledTimes(2);
		expect(onRecovered).toHaveBeenCalledTimes(2);
		expect(onRecovered).toHaveBeenNthCalledWith(2, postReconnectRecoveredCh);
		expect(conn.getChannel('tasks')).toBe(postReconnectRecoveredCh);
	});

	it('aborts an in-progress backoff sleep in recoverChannel() after reconnect() already succeeded', async () => {
		const initialConn = new FakeConnection();
		const initialCh = new FakeChannel();
		initialConn.createChannel.mockResolvedValueOnce(initialCh).mockRejectedValue(new Error('Channel closed'));

		const reconnectedConn = new FakeConnection();
		const reconnectedCh = new FakeChannel();
		const laterRecoveredCh = new FakeChannel();
		reconnectedConn.createChannel.mockResolvedValueOnce(reconnectedCh).mockResolvedValueOnce(laterRecoveredCh);

		mockAmqpConnect.mockResolvedValueOnce(initialConn).mockResolvedValueOnce(reconnectedConn);

		const onRecovered = vi.fn();
		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('tasks', { onRecovered });

		// Trigger channel recovery and flush microtasks so recoverChannel() enters its 1000ms backoff sleep.
		initialCh.emit('close');
		await vi.advanceTimersByTimeAsync(0);

		// Connection drops and reconnects promptly while stale recoverChannel() is still sleeping.
		initialConn.emit('close');
		await vi.advanceTimersByTimeAsync(0);
		expect(conn.getChannel('tasks')).toBe(reconnectedCh);

		// Advance past all backoff windows; stale recoverChannel() must not open a duplicate channel.
		await vi.advanceTimersByTimeAsync(60_000);

		expect(onRecovered).toHaveBeenCalledTimes(1);
		expect(onRecovered).toHaveBeenCalledWith(reconnectedCh);
		expect(reconnectedConn.createChannel).toHaveBeenCalledTimes(1);
		expect(conn.getChannel('tasks')).toBe(reconnectedCh);

		// Subsequent channel close after reconnect still recovers normally.
		reconnectedCh.emit('close');
		await vi.runAllTimersAsync();

		expect(reconnectedConn.createChannel).toHaveBeenCalledTimes(2);
		expect(onRecovered).toHaveBeenCalledTimes(2);
		expect(onRecovered).toHaveBeenNthCalledWith(2, laterRecoveredCh);
		expect(conn.getChannel('tasks')).toBe(laterRecoveredCh);
	});

	it('closes a stale channel resolved after reconnect() superseded recoverChannel() without clobbering entry', async () => {
		const initialConn = new FakeConnection();
		const initialCh = new FakeChannel();
		const staleCreate = createDeferred<FakeChannel>();
		initialConn.createChannel.mockResolvedValueOnce(initialCh).mockReturnValueOnce(staleCreate.promise);

		const reconnectedConn = new FakeConnection();
		const reconnectedCh = new FakeChannel();
		reconnectedConn.createChannel.mockResolvedValueOnce(reconnectedCh);

		mockAmqpConnect.mockResolvedValueOnce(initialConn).mockResolvedValueOnce(reconnectedConn);

		const onRecovered = vi.fn();
		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('tasks', { onRecovered });

		initialCh.emit('close');
		initialConn.emit('close');
		await vi.advanceTimersByTimeAsync(0);

		expect(conn.getChannel('tasks')).toBe(reconnectedCh);

		const staleCh = new FakeChannel();
		staleCreate.resolve(staleCh);
		await vi.advanceTimersByTimeAsync(60_000);

		expect(staleCh.close).toHaveBeenCalledTimes(1);
		expect(staleCh.listenerCount('error')).toBe(1);
		expect(staleCh.listenerCount('close')).toBe(0);
		expect(conn.getChannel('tasks')).toBe(reconnectedCh);
		expect(onRecovered).toHaveBeenCalledTimes(1);
		expect(onRecovered).toHaveBeenCalledWith(reconnectedCh);
	});

	it('exits reconnect() immediately on failure after close() without sleeping or retrying', async () => {
		const initialConn = new FakeConnection();
		const initialCh = new FakeChannel();
		initialConn.createChannel.mockResolvedValueOnce(initialCh);

		const pendingReconnect = createDeferred<FakeConnection>();
		mockAmqpConnect.mockResolvedValueOnce(initialConn).mockReturnValueOnce(pendingReconnect.promise);

		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('tasks');

		initialConn.emit('close');
		await conn.close();

		pendingReconnect.reject(new Error('socket closed'));
		await vi.advanceTimersByTimeAsync(0);
		expect(vi.getTimerCount()).toBe(0);

		await vi.advanceTimersByTimeAsync(60_000);

		expect(mockAmqpConnect).toHaveBeenCalledTimes(2);
		expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('Reconnect attempt'), expect.anything());
		expect(logger.error).not.toHaveBeenCalledWith('RabbitMQ failed to reconnect after all retries');
	});

	it('invokes onRecoveryFailed when recoverChannel() exhausts all retries', async () => {
		const initialConn = new FakeConnection();
		const initialCh = new FakeChannel();
		initialConn.createChannel.mockResolvedValueOnce(initialCh).mockRejectedValue(new Error('channel creation failed'));
		mockAmqpConnect.mockResolvedValueOnce(initialConn);

		const onRecoveryFailed = vi.fn();
		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('eventbus:sub', { onRecoveryFailed });

		initialCh.emit('close');
		await vi.runAllTimersAsync();

		expect(conn.getChannel('eventbus:sub')).toBeUndefined();
		expect(onRecoveryFailed).toHaveBeenCalledTimes(1);
		expect(logger.error).toHaveBeenCalledWith('Failed to recover channel [eventbus:sub] after all retries');
	});

	it('invokes onRecoveryFailed for all managed channels when reconnect() exhausts all retries', async () => {
		const initialConn = new FakeConnection();
		const initialPubCh = new FakeChannel();
		const initialSubCh = new FakeChannel();
		initialConn.createConfirmChannel.mockResolvedValueOnce(initialPubCh);
		initialConn.createChannel.mockResolvedValueOnce(initialSubCh);

		mockAmqpConnect.mockResolvedValueOnce(initialConn).mockRejectedValue(new Error('broker unreachable'));

		const onPubFailed = vi.fn();
		const onSubFailed = vi.fn();
		const logger = makeLogger();
		const conn = await RabbitMQConnection.connect('amqp://localhost', logger);
		await conn.createChannel('eventbus:pub', { confirm: true, onRecoveryFailed: onPubFailed });
		await conn.createChannel('eventbus:sub', { onRecoveryFailed: onSubFailed });

		initialConn.emit('close');
		await vi.runAllTimersAsync();

		expect(conn.isClosed).toBe(true);
		expect(conn.getChannel('eventbus:pub')).toBeUndefined();
		expect(conn.getChannel('eventbus:sub')).toBeUndefined();
		expect(onPubFailed).toHaveBeenCalledTimes(1);
		expect(onSubFailed).toHaveBeenCalledTimes(1);
	});
});
