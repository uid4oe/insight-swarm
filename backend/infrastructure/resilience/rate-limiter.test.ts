import { afterEach, describe, expect, it, vi } from 'vitest';
import { HierarchicalRateLimiter, SharedRateLimiter } from './rate-limiter.js';

describe('SharedRateLimiter', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('allows immediate acquisition up to burst size', async () => {
		vi.useFakeTimers();
		const limiter = new SharedRateLimiter(60, 3); // 1 token/sec, burst = 3

		await limiter.acquire();
		await limiter.acquire();
		await limiter.acquire();

		// 4th request must wait for refill
		let resolved = false;
		const fourth = limiter.acquire().then(() => {
			resolved = true;
		});

		await vi.advanceTimersByTimeAsync(500);
		expect(resolved).toBe(false);

		await vi.advanceTimersByTimeAsync(500);
		await fourth;
		expect(resolved).toBe(true);
	});

	it('preserves strict FIFO fairness when tokens refill while queue is non-empty', async () => {
		vi.useFakeTimers();
		const limiter = new SharedRateLimiter(60, 1); // 1 token/sec, burst = 1
		await limiter.acquire(); // exhaust burst

		const order: string[] = [];
		const first = limiter.acquire().then(() => order.push('first'));
		const second = limiter.acquire().then(() => order.push('second'));

		// Advance enough to refill 1 token, then enqueue a third caller before drain runs
		const third = limiter.acquire().then(() => order.push('third'));

		await vi.advanceTimersByTimeAsync(1000);
		await first;
		expect(order).toEqual(['first']);

		await vi.advanceTimersByTimeAsync(1000);
		await second;
		expect(order).toEqual(['first', 'second']);

		await vi.advanceTimersByTimeAsync(1000);
		await third;
		expect(order).toEqual(['first', 'second', 'third']);
	});

	it('suppresses refills during backoff and sleeps until backoff expires', async () => {
		vi.useFakeTimers();
		const limiter = new SharedRateLimiter(600, 5); // 10 tokens/sec (100ms per token)
		limiter.backoffMs(2000);

		let resolved = false;
		const p = limiter.acquire().then(() => {
			resolved = true;
		});

		// Still blocked just before backoff ends
		await vi.advanceTimersByTimeAsync(1999);
		expect(resolved).toBe(false);

		// Still blocked right at backoff expiry (0 tokens yet; takes 100ms to refill 1 token)
		await vi.advanceTimersByTimeAsync(1);
		expect(resolved).toBe(false);

		// Unblocks after 1 token refills post-backoff
		await vi.advanceTimersByTimeAsync(100);
		await p;
		expect(resolved).toBe(true);
	});

	it('extends backoff window without shortening and avoids overlapping timers', async () => {
		vi.useFakeTimers();
		const limiter = new SharedRateLimiter(600, 5); // 100ms per token
		limiter.backoffMs(1000);

		let resolved = false;
		const p = limiter.acquire().then(() => {
			resolved = true;
		});

		// Shorter backoff must NOT shorten existing 1000ms window
		limiter.backoffMs(200);
		await vi.advanceTimersByTimeAsync(500);
		expect(resolved).toBe(false);

		// Longer backoff extends the window to t=2500
		limiter.backoffMs(2000);
		await vi.advanceTimersByTimeAsync(1500); // t=2000
		expect(resolved).toBe(false);

		await vi.advanceTimersByTimeAsync(600); // t=2600 (2500 + 100ms refill)
		await p;
		expect(resolved).toBe(true);
	});

	it('backoffAgent delegates to backoffMs', async () => {
		vi.useFakeTimers();
		const limiter = new SharedRateLimiter(600, 5);
		limiter.backoffAgent('financial', 500);

		let resolved = false;
		const p = limiter.acquire().then(() => {
			resolved = true;
		});

		await vi.advanceTimersByTimeAsync(450);
		expect(resolved).toBe(false);

		await vi.advanceTimersByTimeAsync(200);
		await p;
		expect(resolved).toBe(true);
	});
});

describe('HierarchicalRateLimiter', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('allows acquire without agentKey (global only)', async () => {
		vi.useFakeTimers();
		const limiter = new HierarchicalRateLimiter(600);
		await limiter.acquire();
	});

	it('isolates per-agent buckets and acquires per-agent token before global token', async () => {
		vi.useFakeTimers();
		// Global RPM = 600 (burst 300), agentCount = 60 -> perAgentRpm = 15 (burst 8, 4s/token)
		// Actually pick clean numbers: globalRpm = 60 (burst 30), agentCount = 30 -> perAgentRpm = 5 (burst 3, 12s/token)
		const limiter = new HierarchicalRateLimiter(60, 30);

		// Exhaust agentA's per-agent burst (3 tokens)
		await limiter.acquire('task1:agentA');
		await limiter.acquire('task1:agentA');
		await limiter.acquire('task1:agentA');

		// agentA's 4th call blocks on its per-agent bucket
		let agentADone = false;
		const blockedA = limiter.acquire('task1:agentA').then(() => {
			agentADone = true;
		});

		// agentB (separate scope key) should still acquire immediately without waiting on agentA
		await limiter.acquire('task1:agentB');
		expect(agentADone).toBe(false);

		// Advance 12s so agentA refills 1 token and completes
		await vi.advanceTimersByTimeAsync(12_000);
		await blockedA;
		expect(agentADone).toBe(true);
	});

	it('does not waste global tokens when a backed-off agent queues behind its per-agent bucket', async () => {
		vi.useFakeTimers();
		// globalRpm = 12 (burst 6, 5s/token), agentCount = 5 -> perAgentRpm = 5 (burst 3, 12s/token)
		const limiter = new HierarchicalRateLimiter(12, 5);

		// Back off agentA only by exhausting its own bucket (3 calls) — consumes 3 of 6 global tokens
		await limiter.acquire('agentA');
		await limiter.acquire('agentA');
		await limiter.acquire('agentA');

		// Queue 5 more calls for agentA — none should consume the remaining 3 global tokens yet
		const pendingA = [
			limiter.acquire('agentA'),
			limiter.acquire('agentA'),
			limiter.acquire('agentA'),
			limiter.acquire('agentA'),
			limiter.acquire('agentA'),
		];

		// agentB can still immediately use the remaining 3 global tokens
		await limiter.acquire('agentB');
		await limiter.acquire('agentB');
		await limiter.acquire('agentB');

		// Clean up pending promises by advancing time
		await vi.advanceTimersByTimeAsync(120_000);
		await Promise.all(pendingA);
	});

	it('backoffAgent affects both global and target per-agent bucket', async () => {
		vi.useFakeTimers();
		const limiter = new HierarchicalRateLimiter(600, 2);
		limiter.backoffAgent('financial', 1000);

		let done = false;
		const p = limiter.acquire('financial').then(() => {
			done = true;
		});

		await vi.advanceTimersByTimeAsync(900);
		expect(done).toBe(false);

		await vi.advanceTimersByTimeAsync(500);
		await p;
		expect(done).toBe(true);
	});

	it('setAgentCount recalculates per-agent RPM for newly created buckets', async () => {
		vi.useFakeTimers();
		// With agentCount=2: perAgentRpm = ceil((60/2)*1.5) = 45 (burst = 23).
		// After setAgentCount(20): perAgentRpm = max(ceil((60/20)*1.5), 5) = 5 (burst = 3, 12s/token).
		const limiter = new HierarchicalRateLimiter(60, 2);
		limiter.setAgentCount(20);

		// First 3 burst calls succeed immediately
		await limiter.acquire('new_agent');
		await limiter.acquire('new_agent');
		await limiter.acquire('new_agent');

		// 4th call must block because the burst size was recalculated to 3 (not 23)
		let fourthDone = false;
		const fourth = limiter.acquire('new_agent').then(() => {
			fourthDone = true;
		});

		await vi.advanceTimersByTimeAsync(11_000);
		expect(fourthDone).toBe(false);

		await vi.advanceTimersByTimeAsync(1_000);
		await fourth;
		expect(fourthDone).toBe(true);
	});
});
