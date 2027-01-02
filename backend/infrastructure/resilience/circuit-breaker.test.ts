import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CircuitOpenError } from '../../domain/ports/circuit-breaker.js';
import { CircuitBreaker } from './circuit-breaker.js';

describe('CircuitBreaker', () => {
	let now: number;

	beforeEach(() => {
		now = 1_000_000;
		vi.spyOn(Date, 'now').mockImplementation(() => now);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	const advance = (ms: number) => {
		now += ms;
	};

	it('starts in closed state', () => {
		const cb = new CircuitBreaker();
		expect(cb.currentState).toBe('closed');
		expect(cb.isOpen).toBe(false);
	});

	it('allows requests when closed', () => {
		const cb = new CircuitBreaker();
		expect(() => cb.check()).not.toThrow();
	});

	it('opens after threshold failures', () => {
		const cb = new CircuitBreaker(3);
		cb.recordFailure();
		cb.recordFailure();
		expect(cb.isOpen).toBe(false);
		cb.recordFailure();
		expect(cb.isOpen).toBe(true);
		expect(cb.currentState).toBe('open');
	});

	it('throws CircuitOpenError when open', () => {
		const cb = new CircuitBreaker(1, 1000);
		cb.recordFailure();
		expect(() => cb.check()).toThrow(CircuitOpenError);
	});

	it('resets failure count on success', () => {
		const cb = new CircuitBreaker(3);
		cb.recordFailure();
		cb.recordFailure();
		cb.recordSuccess();
		cb.recordFailure();
		cb.recordFailure();
		expect(cb.isOpen).toBe(false);
	});

	it('uses configured 1x baseResetTimeout on first open and transitions at exact boundary (>=)', () => {
		const cb = new CircuitBreaker(1, 1000);
		cb.recordFailure(); // 1st open → timeout = 1000ms (1x)
		expect(cb.isOpen).toBe(true);

		advance(999);
		expect(() => cb.check()).toThrow(CircuitOpenError);

		advance(1); // elapsed === 1000ms
		expect(() => cb.check()).not.toThrow();
		expect(cb.currentState).toBe('half-open');
	});

	it('ignores concurrent recordFailure calls while already open (no backoff escalation)', () => {
		const cb = new CircuitBreaker(1, 1000);
		cb.recordFailure(); // opens with consecutiveOpens=1 → timeout = 1000ms

		// Simulate a concurrent burst of failures while already open
		for (let i = 0; i < 10; i++) {
			cb.recordFailure();
		}

		// Should still recover after 1000ms, NOT escalated to 2^10 * 1000
		advance(1000);
		expect(() => cb.check()).not.toThrow();
		expect(cb.currentState).toBe('half-open');
	});

	it('enforces a single in-flight probe during half-open state', () => {
		const cb = new CircuitBreaker(1, 1000);
		cb.recordFailure();

		advance(1000);
		expect(() => cb.check()).not.toThrow(); // probe #1 admitted
		expect(cb.currentState).toBe('half-open');

		// Concurrent callers are rejected while probe #1 is in flight
		expect(() => cb.check()).toThrow(CircuitOpenError);

		// Probe #1 succeeds → still half-open, probe #2 can now enter
		cb.recordSuccess();
		expect(cb.currentState).toBe('half-open');
		expect(() => cb.check()).not.toThrow(); // probe #2 admitted
		expect(() => cb.check()).toThrow(CircuitOpenError); // blocked while probe #2 in flight

		// Probe #2 succeeds → circuit closes
		cb.recordSuccess();
		expect(cb.currentState).toBe('closed');
		expect(() => cb.check()).not.toThrow();
	});

	it('re-opens on failure in half-open state and applies exponential backoff', () => {
		const cb = new CircuitBreaker(1, 1000);

		// 1st open: consecutiveOpens=1 → timeout = 1000ms
		cb.recordFailure();
		expect(cb.isOpen).toBe(true);

		advance(1000);
		cb.check(); // half-open probe #1

		// Probe fails → 2nd open: consecutiveOpens=2 → timeout = 2000ms
		cb.recordFailure();
		expect(cb.isOpen).toBe(true);
		expect(cb.currentState).toBe('open');

		// Still open at 1500ms
		advance(1500);
		expect(() => cb.check()).toThrow(CircuitOpenError);

		// Transitions at 2000ms
		advance(500);
		expect(() => cb.check()).not.toThrow();
		expect(cb.currentState).toBe('half-open');

		// Fail again → 3rd open: consecutiveOpens=3 → timeout = 4000ms
		cb.recordFailure();
		advance(3999);
		expect(() => cb.check()).toThrow(CircuitOpenError);
		advance(1);
		expect(() => cb.check()).not.toThrow();
		expect(cb.currentState).toBe('half-open');
	});
});
