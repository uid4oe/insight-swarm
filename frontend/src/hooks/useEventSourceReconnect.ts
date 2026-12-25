import { useMemo, useRef } from "react";

export const RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 16000, 30000] as const;
export const MIN_RECONNECT_DELAY_MS = 500;
export const MAX_RECONNECT_DELAY_MS = RECONNECT_DELAYS[RECONNECT_DELAYS.length - 1];
export const RECONNECT_JITTER_RATIO = 0.25;
export const MAX_RECONNECT_ATTEMPTS = 12;

export function getReconnectDelay(attempt: number, random: () => number = Math.random): number {
	const safeAttempt = Number.isFinite(attempt) ? Math.floor(attempt) : 1;
	const index = Math.max(0, Math.min(safeAttempt - 1, RECONNECT_DELAYS.length - 1));
	const base = RECONNECT_DELAYS[index];
	const rawRand = random();
	const unit = Number.isFinite(rawRand) ? Math.max(0, Math.min(1, rawRand)) : 0.5;
	const factor = 1 + (unit * 2 - 1) * RECONNECT_JITTER_RATIO;
	return Math.max(MIN_RECONNECT_DELAY_MS, Math.min(MAX_RECONNECT_DELAY_MS, Math.round(base * factor)));
}

export interface EventSourceReconnectHandle {
	open: (url: string) => EventSource;
	isActive: (es: EventSource) => boolean;
	close: () => void;
	resetRetries: () => void;
	scheduleReconnect: (reconnect: () => void) => number;
}

export function useEventSourceReconnect(maxAttempts = MAX_RECONNECT_ATTEMPTS): EventSourceReconnectHandle {
	const esRef = useRef<EventSource | null>(null);
	const retryCountRef = useRef(0);
	const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	return useMemo<EventSourceReconnectHandle>(
		() => ({
			open(url: string) {
				if (retryTimerRef.current) {
					clearTimeout(retryTimerRef.current);
					retryTimerRef.current = null;
				}
				if (esRef.current) {
					esRef.current.close();
					esRef.current = null;
				}
				const es = new EventSource(url);
				esRef.current = es;
				return es;
			},
			isActive(es: EventSource) {
				return esRef.current === es;
			},
			close() {
				if (esRef.current) {
					esRef.current.close();
					esRef.current = null;
				}
				if (retryTimerRef.current) {
					clearTimeout(retryTimerRef.current);
					retryTimerRef.current = null;
				}
			},
			resetRetries() {
				retryCountRef.current = 0;
			},
			scheduleReconnect(reconnect: () => void) {
				if (esRef.current) {
					esRef.current.close();
					esRef.current = null;
				}
				if (retryTimerRef.current) {
					clearTimeout(retryTimerRef.current);
					retryTimerRef.current = null;
				}
				const attempt = Math.min(retryCountRef.current + 1, maxAttempts + 1);
				retryCountRef.current = attempt;
				if (attempt > maxAttempts) {
					return attempt;
				}
				const delay = getReconnectDelay(attempt);
				retryTimerRef.current = setTimeout(() => {
					retryTimerRef.current = null;
					reconnect();
				}, delay);
				return attempt;
			},
		}),
		[maxAttempts],
	);
}
