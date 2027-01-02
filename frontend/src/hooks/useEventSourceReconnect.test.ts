import { describe, expect, it } from "vitest";
import {
	getReconnectDelay,
	MAX_RECONNECT_ATTEMPTS,
	MAX_RECONNECT_DELAY_MS,
	MIN_RECONNECT_DELAY_MS,
	RECONNECT_DELAYS,
	RECONNECT_JITTER_RATIO,
} from "./useEventSourceReconnect";

describe("useEventSourceReconnect", () => {
	it("progresses exponentially across attempts at midpoint jitter and clamps high attempts", () => {
		const mid = () => 0.5;
		expect(RECONNECT_DELAYS).toEqual([1000, 2000, 4000, 8000, 16000, 30000]);
		expect(MAX_RECONNECT_ATTEMPTS).toBeGreaterThanOrEqual(3);

		for (let i = 0; i < RECONNECT_DELAYS.length; i++) {
			expect(getReconnectDelay(i + 1, mid)).toBe(RECONNECT_DELAYS[i]);
		}

		expect(getReconnectDelay(99, mid)).toBe(MAX_RECONNECT_DELAY_MS);
		expect(getReconnectDelay(Number.POSITIVE_INFINITY, mid)).toBe(RECONNECT_DELAYS[0]);
	});

	it("applies bounded jitter within [min, max] and guards non-finite or non-positive inputs", () => {
		for (let attempt = 1; attempt <= RECONNECT_DELAYS.length + 2; attempt++) {
			const base = RECONNECT_DELAYS[Math.min(attempt - 1, RECONNECT_DELAYS.length - 1)];
			const low = getReconnectDelay(attempt, () => 0);
			const high = getReconnectDelay(attempt, () => 1);

			expect(low).toBe(Math.max(MIN_RECONNECT_DELAY_MS, Math.round(base * (1 - RECONNECT_JITTER_RATIO))));
			expect(high).toBe(Math.min(MAX_RECONNECT_DELAY_MS, Math.round(base * (1 + RECONNECT_JITTER_RATIO))));
			expect(low).toBeGreaterThanOrEqual(MIN_RECONNECT_DELAY_MS);
			expect(high).toBeLessThanOrEqual(MAX_RECONNECT_DELAY_MS);
			expect(low).toBeLessThan(high);
		}

		// Clamps non-positive, fractional, and NaN attempt inputs safely
		expect(getReconnectDelay(0, () => 0.5)).toBe(1000);
		expect(getReconnectDelay(-10, () => 0.5)).toBe(1000);
		expect(getReconnectDelay(Number.NaN, () => 0.5)).toBe(1000);
		expect(getReconnectDelay(2.9, () => 0.5)).toBe(2000);

		// Clamps out-of-range and NaN random generators safely
		expect(getReconnectDelay(1, () => -5)).toBe(750);
		expect(getReconnectDelay(1, () => 5)).toBe(1250);
		expect(getReconnectDelay(1, () => Number.NaN)).toBe(1000);
	});
});
