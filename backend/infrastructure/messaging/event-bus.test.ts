import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RabbitMQConnection } from './connection.js';
import { RabbitMQEventBus } from './event-bus.js';

vi.mock('./connection.js', () => ({
	RabbitMQConnection: {
		connect: vi.fn(),
	},
}));

function createDeferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (err: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function setupMockBus() {
	const pubChannel = {
		assertExchange: vi.fn().mockResolvedValue(undefined),
		publish: vi.fn(),
	};
	const subChannel = {
		assertQueue: vi.fn().mockResolvedValue({ queue: 'q-1' }),
		bindQueue: vi.fn().mockResolvedValue(undefined),
		consume: vi.fn().mockResolvedValue({ consumerTag: 'ctag-1' }),
		cancel: vi.fn().mockResolvedValue(undefined),
		deleteQueue: vi.fn().mockResolvedValue(undefined),
	};

	let onPubRecoveryFailed: (() => void) | undefined;
	let onSubRecovered: (() => void) | undefined;
	let onSubRecoveryFailed: (() => void) | undefined;
	const mockConn = {
		isClosed: false,
		createChannel: vi.fn(
			async (
				name: string,
				opts?: { setup?: (ch: unknown) => Promise<void>; onRecovered?: () => void; onRecoveryFailed?: () => void },
			) => {
				if (name === 'eventbus:pub') {
					await opts?.setup?.(pubChannel);
					onPubRecoveryFailed = opts?.onRecoveryFailed;
					return pubChannel;
				}
				onSubRecovered = opts?.onRecovered;
				onSubRecoveryFailed = opts?.onRecoveryFailed;
				return subChannel;
			},
		),
		getChannel: vi.fn((name: string) => (name === 'eventbus:pub' ? pubChannel : subChannel)),
		close: vi.fn().mockResolvedValue(undefined),
	};

	vi.mocked(RabbitMQConnection.connect).mockResolvedValue(mockConn as unknown as RabbitMQConnection);

	return {
		pubChannel,
		subChannel,
		mockConn,
		triggerPubRecoveryFailed: () => onPubRecoveryFailed?.(),
		triggerSubRecovery: () => onSubRecovered?.(),
		triggerSubRecoveryFailed: () => onSubRecoveryFailed?.(),
	};
}

describe('RabbitMQEventBus', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('deletes the queue and skips bind/consume if off() runs while awaiting assertQueue', async () => {
		const { subChannel } = setupMockBus();
		const assertDeferred = createDeferred<{ queue: string }>();
		subChannel.assertQueue.mockReturnValueOnce(assertDeferred.promise);

		const bus = await RabbitMQEventBus.create('amqp://localhost', 'task-race-1');
		const handler = vi.fn();

		const onPromise = bus.on('agent:status', handler);
		// Client disconnects before assertQueue resolves
		bus.off('agent:status', handler);

		assertDeferred.resolve({ queue: 'q-orphan-1' });
		await onPromise;

		expect(subChannel.deleteQueue).toHaveBeenCalledWith('q-orphan-1');
		expect(subChannel.bindQueue).not.toHaveBeenCalled();
		expect(subChannel.consume).not.toHaveBeenCalled();
		expect(subChannel.cancel).not.toHaveBeenCalled();
	});

	it('deletes the queue and skips consume if off() runs while awaiting bindQueue', async () => {
		const { subChannel } = setupMockBus();
		const bindDeferred = createDeferred<void>();
		subChannel.assertQueue.mockResolvedValueOnce({ queue: 'q-orphan-2' });
		subChannel.bindQueue.mockReturnValueOnce(bindDeferred.promise);

		const bus = await RabbitMQEventBus.create('amqp://localhost', 'task-race-2');
		const handler = vi.fn();

		const onPromise = bus.on('agent:status', handler);
		await Promise.resolve();
		bus.off('agent:status', handler);

		bindDeferred.resolve();
		await onPromise;

		expect(subChannel.deleteQueue).toHaveBeenCalledWith('q-orphan-2');
		expect(subChannel.consume).not.toHaveBeenCalled();
	});

	it('immediately cancels consumer and deletes queue if off() runs while awaiting consume', async () => {
		const { subChannel } = setupMockBus();
		const consumeDeferred = createDeferred<{ consumerTag: string }>();
		subChannel.assertQueue.mockResolvedValueOnce({ queue: 'q-orphan-3' });
		subChannel.consume.mockReturnValueOnce(consumeDeferred.promise);

		const bus = await RabbitMQEventBus.create('amqp://localhost', 'task-race-3');
		const handler = vi.fn();

		const onPromise = bus.on('agent:status', handler);
		await Promise.resolve();
		await Promise.resolve();
		bus.off('agent:status', handler);

		consumeDeferred.resolve({ consumerTag: 'ctag-orphan-3' });
		await onPromise;

		expect(subChannel.cancel).toHaveBeenCalledWith('ctag-orphan-3');
		expect(subChannel.deleteQueue).toHaveBeenCalledWith('q-orphan-3');
	});

	it('notifies onClose listeners when sub channel recovers or close() is called', async () => {
		const { triggerSubRecovery } = setupMockBus();
		const bus = await RabbitMQEventBus.create('amqp://localhost', 'task-close-1');

		const recoveryListener = vi.fn();
		bus.onClose(recoveryListener);
		triggerSubRecovery();
		expect(recoveryListener).toHaveBeenCalledTimes(1);

		const closeListener = vi.fn();
		bus.onClose(closeListener);
		await bus.close();
		expect(closeListener).toHaveBeenCalledTimes(1);
		expect(bus.isClosed).toBe(true);
	});

	it('guards emit(), on(), off(), and close() cleanly when conn.getChannel() returns undefined', async () => {
		const { pubChannel, subChannel, mockConn } = setupMockBus();
		const bus = await RabbitMQEventBus.create('amqp://localhost', 'task-undef-channels');

		let capturedConsumerCb: ((msg: { content: Buffer } | null) => void) | undefined;
		subChannel.consume.mockImplementationOnce(async (_queue: string, cb: (msg: { content: Buffer } | null) => void) => {
			capturedConsumerCb = cb;
			return { consumerTag: 'ctag-active' };
		});

		const handler = vi.fn();
		await bus.on('agent:died', handler);

		// Simulate channels being unavailable during recovery
		mockConn.getChannel.mockReturnValue(undefined as never);

		// emit() must no-op without throwing TypeError
		expect(() => bus.emit('agent:died', { agent_id: 'financial' })).not.toThrow();
		expect(pubChannel.publish).not.toHaveBeenCalled();

		// on() must fail cleanly with an explicit availability Error rather than TypeError
		const unavailableHandler = vi.fn();
		await expect(bus.on('agent:status', unavailableHandler)).rejects.toThrow(
			'RabbitMQ subscription channel is not available',
		);

		// off() must clean up local handler tracking without throwing TypeError
		expect(() => bus.off('agent:died', handler)).not.toThrow();
		expect(subChannel.cancel).not.toHaveBeenCalled();

		// In-flight message delivered after off() must be ignored because the entry was cancelled
		capturedConsumerCb?.({ content: Buffer.from(JSON.stringify({ agent_id: 'financial' })) });
		expect(handler).not.toHaveBeenCalled();

		// Register a second active subscription, drop subChannel again, then close() must still close conn
		mockConn.getChannel.mockImplementation((name: string) => (name === 'eventbus:pub' ? pubChannel : subChannel));
		const secondHandler = vi.fn();
		await bus.on('agent:status', secondHandler);
		mockConn.getChannel.mockReturnValue(undefined as never);

		await expect(bus.close()).resolves.toBeUndefined();
		expect(mockConn.close).toHaveBeenCalledTimes(1);
		expect(bus.isClosed).toBe(true);
	});

	it('does not throw TypeError from cleanupPending when subChannel becomes undefined mid-on()', async () => {
		const { subChannel, mockConn } = setupMockBus();
		const bindDeferred = createDeferred<void>();
		subChannel.assertQueue.mockResolvedValueOnce({ queue: 'q-mid-close' });
		subChannel.bindQueue.mockReturnValueOnce(bindDeferred.promise);

		const bus = await RabbitMQEventBus.create('amqp://localhost', 'task-mid-undef');
		const handler = vi.fn();

		const onPromise = bus.on('agent:status', handler);
		await Promise.resolve();

		// Channel drops mid-on() and bindQueue rejects
		mockConn.getChannel.mockReturnValue(undefined as never);
		bindDeferred.reject(new Error('Channel closed'));

		await expect(onPromise).resolves.toBeUndefined();
		expect(subChannel.deleteQueue).not.toHaveBeenCalled();
		expect(subChannel.cancel).not.toHaveBeenCalled();
	});

	it('closes connection idempotently and notifies onClose listeners when sub channel recovery fails permanently', async () => {
		const { mockConn, triggerSubRecoveryFailed } = setupMockBus();
		const bus = await RabbitMQEventBus.create('amqp://localhost', 'task-recovery-failed');

		const closeListener = vi.fn();
		bus.onClose(closeListener);

		triggerSubRecoveryFailed();

		expect(bus.isClosed).toBe(true);
		expect(closeListener).toHaveBeenCalledTimes(1);

		await bus.close();
		expect(mockConn.close).toHaveBeenCalledTimes(1);
	});

	it('closes the bus, cancels active consumers, and notifies onClose listeners when pub channel recovery fails permanently', async () => {
		const { subChannel, mockConn, triggerPubRecoveryFailed, triggerSubRecoveryFailed } = setupMockBus();
		const bus = await RabbitMQEventBus.create('amqp://localhost', 'task-pub-recovery-failed');

		await bus.on('agent:status', vi.fn());
		const closeListener = vi.fn();
		bus.onClose(closeListener);

		triggerPubRecoveryFailed();
		// Simulating both channels failing on full reconnect exhaustion must not duplicate close or notifications
		triggerSubRecoveryFailed();

		expect(bus.isClosed).toBe(true);
		expect(closeListener).toHaveBeenCalledTimes(1);

		await bus.close();
		expect(subChannel.cancel).toHaveBeenCalledWith('ctag-1');
		expect(mockConn.close).toHaveBeenCalledTimes(1);
	});

	it('skips deleteQueue on a newly recovered sub channel during on() cleanup', async () => {
		const { subChannel, mockConn } = setupMockBus();
		const bindDeferred = createDeferred<void>();
		subChannel.assertQueue.mockResolvedValueOnce({ queue: 'q-old-conn' });
		subChannel.bindQueue.mockReturnValueOnce(bindDeferred.promise);

		const newSubChannel = {
			assertQueue: vi.fn(),
			bindQueue: vi.fn(),
			consume: vi.fn(),
			cancel: vi.fn().mockResolvedValue(undefined),
			deleteQueue: vi.fn().mockResolvedValue(undefined),
		};

		const bus = await RabbitMQEventBus.create('amqp://localhost', 'task-reconn-cleanup');
		const handler = vi.fn();

		const onPromise = bus.on('agent:status', handler);
		await Promise.resolve();

		// Connection drops and reconnects with a brand-new sub channel before bindQueue settles
		mockConn.getChannel.mockImplementation((name: string) =>
			name === 'eventbus:sub' ? (newSubChannel as never) : (subChannel as never),
		);
		bus.off('agent:status', handler);
		bindDeferred.resolve();

		await onPromise;
		expect(newSubChannel.deleteQueue).not.toHaveBeenCalled();
		expect(newSubChannel.cancel).not.toHaveBeenCalled();
		expect(subChannel.deleteQueue).not.toHaveBeenCalled();
	});

	it('closes its dedicated connection if channel setup fails during create()', async () => {
		const { mockConn } = setupMockBus();
		mockConn.createChannel.mockRejectedValueOnce(new Error('exchange assertion failed'));

		await expect(RabbitMQEventBus.create('amqp://localhost', 'task-create-fail')).rejects.toThrow(
			'exchange assertion failed',
		);
		expect(mockConn.close).toHaveBeenCalledTimes(1);
	});
});
