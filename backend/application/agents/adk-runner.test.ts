import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type CircuitBreakerPort, CircuitOpenError } from '../../domain/ports/circuit-breaker.js';
import type { SwarmEventBus } from '../../domain/ports/event-bus.js';
import type { KnowledgeGraphDB } from '../../domain/ports/knowledge-graph.js';
import type { Logger } from '../../domain/ports/logger.js';
import type { RateLimiter } from '../../domain/ports/rate-limiter.js';
import { AdkRunner } from './adk-runner.js';

const mockRunAsync = vi.fn();

vi.mock('@google/adk', () => {
	class MockInMemorySessionService {
		createSession = vi.fn().mockResolvedValue(undefined);
		deleteSession = vi.fn().mockResolvedValue(undefined);
	}
	class MockLlmAgent {
		constructor(public opts: unknown) {}
	}
	class MockRunner {
		runAsync = (...args: unknown[]) => mockRunAsync(...args);
	}
	class MockLoggingPlugin {}
	return {
		InMemorySessionService: MockInMemorySessionService,
		LlmAgent: MockLlmAgent,
		Runner: MockRunner,
		LoggingPlugin: MockLoggingPlugin,
	};
});

function createMocks(circuitBreaker?: CircuitBreakerPort) {
	const db = {
		heartbeat: vi.fn().mockResolvedValue(undefined),
		updateAgentStatus: vi.fn().mockResolvedValue(undefined),
	} as unknown as KnowledgeGraphDB;
	const eventBus = {
		isClosed: false,
		emit: vi.fn(),
		on: vi.fn(),
		off: vi.fn(),
		close: vi.fn(),
	} as unknown as SwarmEventBus;
	const rateLimiter: RateLimiter = {
		acquire: vi.fn().mockResolvedValue(undefined),
		backoffMs: vi.fn(),
		backoffAgent: vi.fn(),
	};
	const logger: Logger = {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};
	const runner = new AdkRunner({
		agentId: 'financial',
		model: 'gemini-3.8-flash',
		systemPrompt: 'Test prompt',
		maxTurnsPerRound: 5,
		db,
		eventBus,
		rateLimiter,
		logger,
		circuitBreaker,
	});
	return { runner, db, eventBus, rateLimiter, logger };
}

async function* yieldEvents(events: Array<Record<string, unknown>>) {
	for (const event of events) {
		yield event;
	}
}

describe('AdkRunner', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('sends periodic heartbeats while sleeping on CircuitOpenError and wakes immediately on abort', async () => {
		vi.useFakeTimers();
		try {
			let running = true;
			const abortController = new AbortController();
			const circuitBreaker: CircuitBreakerPort = {
				check: vi.fn().mockImplementation(() => {
					throw new CircuitOpenError(600_000);
				}),
				recordSuccess: vi.fn(),
				recordFailure: vi.fn(),
				isOpen: true,
				currentState: 'open',
			};
			const { runner, db } = createMocks(circuitBreaker);

			const runPromise = runner.run('Analyze Acme', 1, [], {
				isRoundReady: () => false,
				isRunning: () => running,
				signal: abortController.signal,
			});

			// Advance 45s into the 10-minute circuit backoff — must send 3 heartbeats (at 15s, 30s, 45s)
			await vi.advanceTimersByTimeAsync(45_000);
			expect(db.heartbeat).toHaveBeenCalledTimes(3);

			// Abort during the remaining 9+ minutes — runPromise must settle immediately without waiting 10 min
			running = false;
			abortController.abort();
			await runPromise;
			expect(mockRunAsync).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('retries MALFORMED_FUNCTION_CALL without tripping a closed circuit breaker', async () => {
		vi.useFakeTimers();
		try {
			const circuitBreaker: CircuitBreakerPort = {
				check: vi.fn(),
				recordSuccess: vi.fn(),
				recordFailure: vi.fn(),
				isOpen: false,
				currentState: 'closed',
			};
			const { runner } = createMocks(circuitBreaker);

			mockRunAsync
				.mockImplementationOnce(() => yieldEvents([{ errorCode: 'MALFORMED_FUNCTION_CALL', errorMessage: 'bad args' }]))
				.mockImplementationOnce(() => yieldEvents([{ content: { parts: [{ text: 'Recovered output' }] } }]));

			const runPromise = runner.run('Analyze Acme', 1, [], {
				isRoundReady: () => false,
				isRunning: () => true,
			});

			await vi.advanceTimersByTimeAsync(5_000);
			await runPromise;

			expect(mockRunAsync).toHaveBeenCalledTimes(2);
			expect(circuitBreaker.recordFailure).not.toHaveBeenCalled();
			expect(circuitBreaker.recordSuccess).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('releases half-open probe on MALFORMED_FUNCTION_CALL and still records failure on 503 stream errors', async () => {
		vi.useFakeTimers();
		try {
			const halfOpenBreaker: CircuitBreakerPort = {
				check: vi.fn(),
				recordSuccess: vi.fn(),
				recordFailure: vi.fn(),
				isOpen: false,
				currentState: 'half-open',
			};
			const { runner: halfOpenRunner } = createMocks(halfOpenBreaker);
			mockRunAsync
				.mockImplementationOnce(() => yieldEvents([{ errorCode: 'MALFORMED_FUNCTION_CALL', errorMessage: 'bad args' }]))
				.mockImplementationOnce(() => yieldEvents([{ content: { parts: [{ text: 'ok' }] } }]));

			const p1 = halfOpenRunner.run('Analyze Acme', 1, [], {
				isRoundReady: () => false,
				isRunning: () => true,
			});
			await vi.advanceTimersByTimeAsync(5_000);
			await p1;

			expect(halfOpenBreaker.recordFailure).not.toHaveBeenCalled();
			expect(halfOpenBreaker.recordSuccess).toHaveBeenCalledTimes(2);

			// Real infrastructure 503 stream error MUST call recordFailure()
			const closedBreaker: CircuitBreakerPort = {
				check: vi.fn(),
				recordSuccess: vi.fn(),
				recordFailure: vi.fn(),
				isOpen: false,
				currentState: 'closed',
			};
			const { runner: closedRunner } = createMocks(closedBreaker);
			mockRunAsync
				.mockImplementationOnce(() => yieldEvents([{ errorCode: '503', errorMessage: 'Service unavailable' }]))
				.mockImplementationOnce(() => yieldEvents([{ content: { parts: [{ text: 'ok' }] } }]));

			const p2 = closedRunner.run('Analyze Acme', 1, [], {
				isRoundReady: () => false,
				isRunning: () => true,
			});
			await vi.advanceTimersByTimeAsync(5_000);
			await p2;

			expect(closedBreaker.recordFailure).toHaveBeenCalledTimes(1);
			expect(closedBreaker.recordSuccess).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});
