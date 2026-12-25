import { describe, expect, it } from 'vitest';
import { envSchema, parseEnv } from './env.js';

const BASE_ENV = {
	GEMINI_API_KEY: 'test-key',
	RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
	DATABASE_URL: 'postgresql://insight:insight@localhost:5432/insight_swarm',
};

describe('env validation', () => {
	it('applies expected defaults when only required vars are set', () => {
		const env = parseEnv(BASE_ENV);
		expect(env.NODE_ENV).toBe('development');
		expect(env.API_PORT).toBe(3000);
		expect(env.GEMINI_MODEL).toBe('gemini-3.8-flash');
		expect(env.GOOGLE_SEARCH_ENABLED).toBe(true);
		expect(env.ADK_DEBUG).toBe(false);
		expect(env.MAX_ROUNDS).toBe(4);
		expect(env.TASK_QUEUE_RETRY_DELAYS).toEqual([5000, 30000, 120000]);
	});

	it('parses boolean env strings accurately including false, 0, no, and empty string', () => {
		for (const falsy of ['false', 'FALSE', '0', 'no', 'No', '', '  false  ']) {
			const env = parseEnv({
				...BASE_ENV,
				GOOGLE_SEARCH_ENABLED: falsy,
				ADK_DEBUG: falsy,
			});
			expect(env.GOOGLE_SEARCH_ENABLED).toBe(false);
			expect(env.ADK_DEBUG).toBe(false);
		}

		for (const truthy of ['true', 'TRUE', '1', 'yes', 'Yes', ' true ']) {
			const env = parseEnv({
				...BASE_ENV,
				GOOGLE_SEARCH_ENABLED: truthy,
				ADK_DEBUG: truthy,
			});
			expect(env.GOOGLE_SEARCH_ENABLED).toBe(true);
			expect(env.ADK_DEBUG).toBe(true);
		}
	});

	it('rejects invalid boolean strings', () => {
		for (const bad of ['maybe', '2', 'on', 'off', 'yup']) {
			const result = envSchema.safeParse({ ...BASE_ENV, GOOGLE_SEARCH_ENABLED: bad });
			expect(result.success).toBe(false);
		}
	});

	it('rejects missing required environment variables', () => {
		expect(() => parseEnv({})).toThrow();
		const missingKey = envSchema.safeParse({
			RABBITMQ_URL: BASE_ENV.RABBITMQ_URL,
			DATABASE_URL: BASE_ENV.DATABASE_URL,
		});
		expect(missingKey.success).toBe(false);
	});

	it('defaults GEMINI_MODEL on missing, empty, or whitespace-only values and trims custom models', () => {
		expect(parseEnv(BASE_ENV).GEMINI_MODEL).toBe('gemini-3.8-flash');
		expect(parseEnv({ ...BASE_ENV, GEMINI_MODEL: undefined }).GEMINI_MODEL).toBe('gemini-3.8-flash');

		for (const blank of ['', '   ', '\t\n  ']) {
			expect(parseEnv({ ...BASE_ENV, GEMINI_MODEL: blank }).GEMINI_MODEL).toBe('gemini-3.8-flash');
		}

		expect(parseEnv({ ...BASE_ENV, GEMINI_MODEL: 'gemini-2.5-pro' }).GEMINI_MODEL).toBe('gemini-2.5-pro');
		expect(parseEnv({ ...BASE_ENV, GEMINI_MODEL: '  gemini-2.5-flash  ' }).GEMINI_MODEL).toBe('gemini-2.5-flash');
	});

	it('parses custom retry delays and falls back on malformed values', () => {
		expect(parseEnv({ ...BASE_ENV, TASK_QUEUE_RETRY_DELAYS: '1000,2000,4000' }).TASK_QUEUE_RETRY_DELAYS).toEqual([
			1000, 2000, 4000,
		]);
		expect(parseEnv({ ...BASE_ENV, TASK_QUEUE_RETRY_DELAYS: 'abc,-1,0' }).TASK_QUEUE_RETRY_DELAYS).toEqual([
			5000, 30000, 120000,
		]);
	});
});
