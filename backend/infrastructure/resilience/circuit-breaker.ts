// ── Circuit Breaker ─────────────────────────────────────────────────────────
// Concrete implementation + interface. Shared across all agents to prevent
// cascading retries when the Gemini API is down. Uses a closed/open/half-open
// state machine with multi-probe recovery and exponential backoff on the
// reset timeout.

import { type CircuitBreakerPort, CircuitOpenError } from '../../domain/ports/circuit-breaker.js';

// ── Implementation ──────────────────────────────────────────────────────────

/** Max number of successful probes required to close from half-open state. */
const HALF_OPEN_PROBES_REQUIRED = 2;
/** Max reset timeout after repeated failures (10 minutes). */
const MAX_RESET_TIMEOUT_MS = 600_000;

export class CircuitBreaker implements CircuitBreakerPort {
	private state: 'closed' | 'open' | 'half-open' = 'closed';
	private failures = 0;
	private halfOpenSuccesses = 0;
	private halfOpenProbeInFlight = false;
	private lastFailure = 0;
	private consecutiveOpens = 0;
	private readonly threshold: number;
	private readonly baseResetTimeout: number;

	constructor(threshold = 5, resetTimeout = 60_000) {
		this.threshold = threshold;
		this.baseResetTimeout = resetTimeout;
	}

	/** Current reset timeout with exponential backoff for repeated failures. */
	private get resetTimeout(): number {
		const exponent = Math.max(0, this.consecutiveOpens - 1);
		return Math.min(MAX_RESET_TIMEOUT_MS, this.baseResetTimeout * 2 ** exponent);
	}

	/** Throws if circuit is open or a half-open probe is already in flight. */
	check(): void {
		if (this.state === 'closed') return;

		if (this.state === 'half-open') {
			if (this.halfOpenProbeInFlight) {
				const retryMs = Math.max(100, Math.min(this.baseResetTimeout, 5_000));
				throw new CircuitOpenError(retryMs);
			}
			this.halfOpenProbeInFlight = true;
			return;
		}

		// state === 'open'
		const elapsed = Date.now() - this.lastFailure;
		if (elapsed >= this.resetTimeout) {
			this.state = 'half-open';
			this.halfOpenSuccesses = 0;
			this.halfOpenProbeInFlight = true;
			return; // allow single probe request
		}
		throw new CircuitOpenError(this.resetTimeout - elapsed);
	}

	recordSuccess(): void {
		if (this.state === 'half-open') {
			this.halfOpenProbeInFlight = false;
			this.halfOpenSuccesses++;
			if (this.halfOpenSuccesses >= HALF_OPEN_PROBES_REQUIRED) {
				// Enough successful probes — fully close the circuit
				this.failures = 0;
				this.consecutiveOpens = 0;
				this.state = 'closed';
			}
			return;
		}
		this.failures = 0;
		this.consecutiveOpens = 0;
		this.halfOpenProbeInFlight = false;
		this.state = 'closed';
	}

	recordFailure(): void {
		// Ignore concurrent failures arriving while already open so a burst
		// does not immediately escalate backoff to the cap.
		if (this.state === 'open') return;

		this.failures++;
		this.lastFailure = Date.now();
		if (this.state === 'half-open') {
			// Half-open probe failed — reset success counter, re-open with increased backoff
			this.halfOpenSuccesses = 0;
			this.halfOpenProbeInFlight = false;
			this.consecutiveOpens++;
			this.state = 'open';
		} else if (this.failures >= this.threshold) {
			this.consecutiveOpens++;
			this.state = 'open';
		}
	}

	get isOpen(): boolean {
		return this.state === 'open';
	}

	get currentState(): string {
		return this.state;
	}
}
