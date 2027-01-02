// ── ADK Generate ────────────────────────────────────────────────────────────
// One-shot LLM call via ADK. Replaces the LLMProvider port for simple
// "prompt in -> text out" use cases (e.g. summary generation).

import { randomUUID } from 'node:crypto';
import { InMemorySessionService, LlmAgent, Runner } from '@google/adk';
import type { CircuitBreakerPort } from '../../domain/ports/circuit-breaker.js';
import type { RateLimiter } from '../../domain/ports/rate-limiter.js';
import { extractAdkError, NORMAL_FINISH_CODES } from './adk-runner.js';
import { PERMISSIVE_SAFETY } from './safety.js';

const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Run a single-turn ADK agent and return the final text response.
 * No tools - just a system instruction + user message -> model text.
 * Throws if the API returns an error, times out, or returns an empty error response.
 */
export async function adkGenerate(options: {
	model: string;
	systemInstruction: string;
	userMessage: string;
	maxOutputTokens?: number;
	rateLimiter?: RateLimiter;
	circuitBreaker?: CircuitBreakerPort;
	timeoutMs?: number;
}): Promise<string> {
	const {
		model,
		systemInstruction,
		userMessage,
		maxOutputTokens = 8192,
		rateLimiter,
		circuitBreaker,
		timeoutMs = DEFAULT_TIMEOUT_MS,
	} = options;

	circuitBreaker?.check();

	const sessionService = new InMemorySessionService();
	const appName = 'insight-swarm-oneshot';
	const sessionId = `oneshot_${randomUUID()}`;
	let sessionCreated = false;
	let timeoutId: ReturnType<typeof setTimeout> | undefined;

	try {
		if (rateLimiter) {
			await rateLimiter.acquire();
		}

		const agent = new LlmAgent({
			name: 'oneshot',
			model,
			instruction: systemInstruction,
			tools: [],
			generateContentConfig: { maxOutputTokens, safetySettings: PERMISSIVE_SAFETY },
		});

		const runner = new Runner({ appName, agent, sessionService });
		await sessionService.createSession({ appName, userId: 'system', sessionId });
		sessionCreated = true;

		let finalText = '';
		let lastErrorCode: string | undefined;
		let lastErrorMessage: string | undefined;
		let timedOut = false;

		const timeoutPromise = new Promise<never>((_, reject) => {
			timeoutId = setTimeout(() => {
				timedOut = true;
				reject(new Error(`ADK generate timed out after ${Math.ceil(timeoutMs / 1000)}s`));
			}, timeoutMs);
			timeoutId.unref?.();
		});
		timeoutPromise.catch(() => {});

		const runPromise = (async () => {
			for await (const event of runner.runAsync({
				userId: 'system',
				sessionId,
				newMessage: { role: 'user', parts: [{ text: userMessage }] },
				runConfig: { maxLlmCalls: 1 },
			})) {
				if (timedOut) break;

				// Detect ADK error events (ignoring normal finish codes like STOP / MAX_TOKENS)
				const adkError = extractAdkError(event);
				if (adkError && !NORMAL_FINISH_CODES.has(adkError.code)) {
					lastErrorCode = adkError.code;
					lastErrorMessage = adkError.message;
				}

				if (event.content?.parts) {
					for (const part of event.content.parts) {
						if ('text' in part && part.text) {
							finalText = part.text;
						}
					}
				}
			}
		})();
		// Prevent unhandled rejection if timeout wins the race before runPromise settles
		runPromise.catch(() => {});

		await Promise.race([runPromise, timeoutPromise]);

		// If the API errored and we got no text, throw so callers can retry
		if (!finalText && lastErrorCode) {
			throw new Error(`ADK generate failed: ${lastErrorCode} - ${lastErrorMessage}`);
		}

		circuitBreaker?.recordSuccess();
		return finalText;
	} catch (err) {
		circuitBreaker?.recordFailure();
		throw err;
	} finally {
		clearTimeout(timeoutId);
		if (sessionCreated) {
			await sessionService.deleteSession({ appName, userId: 'system', sessionId }).catch(() => {});
		}
	}
}
