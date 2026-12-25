import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CircuitBreakerPort } from '../../../domain/ports/circuit-breaker.js';
import type { Logger } from '../../../domain/ports/logger.js';
import type { RateLimiter } from '../../../domain/ports/rate-limiter.js';
import {
	createWebSearchTool,
	isRedirectHostUrl,
	resolveGroundingSources,
	WebSearchBudget,
} from './google-search-limited.js';

const mockRunAsync = vi.fn();

vi.mock('@google/adk', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@google/adk')>();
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
	return {
		...actual,
		InMemorySessionService: MockInMemorySessionService,
		LlmAgent: MockLlmAgent,
		Runner: MockRunner,
	};
});

async function* yieldEvents(events: Array<Record<string, unknown>>) {
	for (const event of events) {
		yield event;
	}
}

describe('createWebSearchTool ADK stream error handling', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('records circuit breaker failure and agent backoff on 429/503 stream error events instead of recordSuccess', async () => {
		const rateLimiter: RateLimiter = {
			acquire: vi.fn().mockResolvedValue(undefined),
			backoffMs: vi.fn(),
			backoffAgent: vi.fn(),
		};
		const circuitBreaker: CircuitBreakerPort = {
			check: vi.fn(),
			recordSuccess: vi.fn(),
			recordFailure: vi.fn(),
			isOpen: false,
			currentState: 'closed',
		};
		const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

		const tool = createWebSearchTool({
			model: 'gemini-3.8-flash',
			maxCallsPerRound: 3,
			rateLimiter,
			circuitBreaker,
			agentId: 'financial',
			logger,
			round: 1,
			budget: new WebSearchBudget(),
		});

		mockRunAsync.mockImplementationOnce(() => yieldEvents([{ errorCode: '429', errorMessage: 'RESOURCE_EXHAUSTED' }]));

		const res429 = await tool.runAsync({ args: { query: 'Stripe 2026 revenue' }, toolContext: {} as never });
		expect(String(res429)).toContain('temporary service error');
		expect(circuitBreaker.recordFailure).toHaveBeenCalledTimes(1);
		expect(circuitBreaker.recordSuccess).not.toHaveBeenCalled();
		expect(rateLimiter.backoffAgent).toHaveBeenCalledWith('financial', 5_000);

		mockRunAsync.mockImplementationOnce(() => yieldEvents([{ errorCode: '503', errorMessage: 'Backend unavailable' }]));

		const res503 = await tool.runAsync({ args: { query: 'Stripe valuation' }, toolContext: {} as never });
		expect(String(res503)).toContain('temporary service error');
		expect(circuitBreaker.recordFailure).toHaveBeenCalledTimes(2);
		expect(circuitBreaker.recordSuccess).not.toHaveBeenCalled();
	});

	it('ignores STOP finish code and records circuit breaker success on normal search output', async () => {
		const rateLimiter: RateLimiter = {
			acquire: vi.fn().mockResolvedValue(undefined),
			backoffMs: vi.fn(),
			backoffAgent: vi.fn(),
		};
		const circuitBreaker: CircuitBreakerPort = {
			check: vi.fn(),
			recordSuccess: vi.fn(),
			recordFailure: vi.fn(),
			isOpen: false,
			currentState: 'closed',
		};
		const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

		const tool = createWebSearchTool({
			model: 'gemini-3.8-flash',
			maxCallsPerRound: 3,
			rateLimiter,
			circuitBreaker,
			agentId: 'market',
			logger,
			round: 1,
			budget: new WebSearchBudget(),
		});

		mockRunAsync.mockImplementationOnce(() =>
			yieldEvents([{ errorCode: 'STOP', content: { parts: [{ text: 'Stripe processed $1.4T in 2024.' }] } }]),
		);

		const res = await tool.runAsync({ args: { query: 'Stripe payment volume' }, toolContext: {} as never });
		expect(String(res)).toContain('Stripe processed $1.4T in 2024.');
		expect(circuitBreaker.recordSuccess).toHaveBeenCalledTimes(1);
		expect(circuitBreaker.recordFailure).not.toHaveBeenCalled();
	});
});

describe('isRedirectHostUrl', () => {
	it('accepts only https URLs whose exact hostname is vertexaisearch.cloud.google.com', () => {
		expect(isRedirectHostUrl('https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc123')).toBe(true);
		expect(isRedirectHostUrl('https://vertexaisearch.cloud.google.com:443/redirect')).toBe(true);
		expect(isRedirectHostUrl('https://VERTEXAISEARCH.CLOUD.GOOGLE.COM/grounding-api-redirect/abc')).toBe(true);
	});

	it('rejects non-https schemes, substring bypasses, subdomains, userinfo, trailing dots, and control chars', () => {
		expect(isRedirectHostUrl('http://vertexaisearch.cloud.google.com/grounding-api-redirect/abc123')).toBe(false);
		expect(isRedirectHostUrl('http://169.254.169.254/?vertexaisearch.cloud.google.com')).toBe(false);
		expect(isRedirectHostUrl('https://evil.example/vertexaisearch.cloud.google.com')).toBe(false);
		expect(isRedirectHostUrl('https://vertexaisearch.cloud.google.com.evil.example/redirect')).toBe(false);
		expect(isRedirectHostUrl('https://evil.vertexaisearch.cloud.google.com/redirect')).toBe(false);
		expect(isRedirectHostUrl('https://vertexaisearch.cloud.google.com@evil.example/redirect')).toBe(false);
		expect(isRedirectHostUrl('https://user:pass@vertexaisearch.cloud.google.com/redirect')).toBe(false);
		expect(isRedirectHostUrl('https://user@vertexaisearch.cloud.google.com/redirect')).toBe(false);
		expect(isRedirectHostUrl('https://:pass@vertexaisearch.cloud.google.com/redirect')).toBe(false);
		expect(isRedirectHostUrl('https://vertexaisearch.cloud.google.com./redirect')).toBe(false);
		expect(isRedirectHostUrl('https://vertexaisearch.cloud.google.com:8443/redirect')).toBe(false);
		expect(isRedirectHostUrl('https://vertexaisearch.cloud.google.com/redirect\n')).toBe(false);
	});

	it('rejects malformed and missing-authority URLs', () => {
		expect(isRedirectHostUrl('')).toBe(false);
		expect(isRedirectHostUrl('not-a-url')).toBe(false);
		expect(isRedirectHostUrl('https://')).toBe(false);
		expect(isRedirectHostUrl('https://vertexaisearch.cloud.google.com:abc/redirect')).toBe(false);
		expect(isRedirectHostUrl('https:\\\\vertexaisearch.cloud.google.com/redirect')).toBe(false);
		expect(isRedirectHostUrl('https:/vertexaisearch.cloud.google.com/redirect')).toBe(false);
	});
});

describe('resolveGroundingSources SSRF and redirect validation', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('does not call fetch for hostname-substring bypass URLs', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		const sources = await resolveGroundingSources([
			{ url: 'http://169.254.169.254/?vertexaisearch.cloud.google.com', title: 'Metadata SSRF' },
			{ url: 'https://evil.example/vertexaisearch.cloud.google.com', title: 'Path SSRF' },
			{ url: 'https://vertexaisearch.cloud.google.com.evil.example/path', title: 'Suffix SSRF' },
		]);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(sources).toHaveLength(3);
	});

	it('rejects unsafe Location headers returned by the redirect host', async () => {
		const unsafeLocations = [
			'javascript:alert(1)',
			'data:text/html,<script>alert(1)</script>',
			'file:///etc/passwd',
			'/relative/path',
			'https://vertexaisearch.cloud.google.com/loop',
			'https://VERTEXAISEARCH.CLOUD.GOOGLE.COM/loop',
			'https://vertexaisearch.cloud.google.com./loop',
			'https://VERTEXAISEARCH.CLOUD.GOOGLE.COM./loop',
			'https://example.com/injected\r\nheader',
		];

		const fetchMock = vi.fn().mockImplementation(async (input: string) => {
			const idx = Number(new URL(input).searchParams.get('i'));
			const location = unsafeLocations[idx];
			return {
				headers: {
					get: (name: string) => (name.toLowerCase() === 'location' ? location : null),
				},
			};
		});
		vi.stubGlobal('fetch', fetchMock);

		const resolved = await resolveGroundingSources(
			unsafeLocations.map((_, idx) => ({
				url: `https://vertexaisearch.cloud.google.com/grounding-api-redirect/item?i=${idx}`,
				title: `Unsafe ${idx}`,
			})),
		);

		expect(fetchMock).toHaveBeenCalledTimes(unsafeLocations.length);
		expect(resolved).toEqual([]);
	});

	it('resolves uppercase redirect host URLs via case normalization', async () => {
		const fetchMock = vi.fn().mockResolvedValueOnce(
			new Response(null, {
				status: 302,
				headers: { location: 'https://example.com/normalized' },
			}),
		);
		vi.stubGlobal('fetch', fetchMock);

		const resolved = await resolveGroundingSources([
			{ url: 'https://VERTEXAISEARCH.CLOUD.GOOGLE.COM/grounding-api-redirect/abc', title: 'Upper Host' },
		]);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith(
			'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc',
			expect.objectContaining({ method: 'HEAD', redirect: 'manual' }),
		);
		expect(resolved).toEqual([{ url: 'https://example.com/normalized', title: 'Upper Host' }]);
	});

	it('drops trailing-dot, non-https, non-default-port, and credentialed redirect-host URLs without calling fetch', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		const resolved = await resolveGroundingSources([
			{ url: 'https://vertexaisearch.cloud.google.com./redirect', title: 'Trailing Dot' },
			{ url: 'http://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'HTTP Redirect' },
			{ url: 'https://vertexaisearch.cloud.google.com:8443/redirect', title: 'Non-Default Port' },
			{ url: 'https://user@vertexaisearch.cloud.google.com/redirect', title: 'Username Only' },
			{ url: 'https://:pass@vertexaisearch.cloud.google.com/redirect', title: 'Password Only' },
		]);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(resolved).toEqual([]);
	});

	it('resolves valid Google redirect URLs and omits non-http(s) grounding sources', async () => {
		const fetchMock = vi.fn().mockResolvedValueOnce(
			new Response(null, {
				status: 302,
				headers: { location: 'https://example.com/article' },
			}),
		);
		vi.stubGlobal('fetch', fetchMock);

		const resolved = await resolveGroundingSources([
			{ url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/valid', title: 'Valid Article' },
			{ url: 'javascript:alert(1)', title: 'Bad JS' },
			{ url: 'data:text/html,hi', title: 'Bad Data' },
			{ url: 'file:///etc/passwd', title: 'Bad File' },
			{ url: 'https://direct.example.com/report', title: 'Direct Report' },
		]);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith(
			'https://vertexaisearch.cloud.google.com/grounding-api-redirect/valid',
			expect.objectContaining({ method: 'HEAD', redirect: 'manual' }),
		);
		expect(resolved).toEqual([
			{ url: 'https://example.com/article', title: 'Valid Article' },
			{ url: 'https://direct.example.com/report', title: 'Direct Report' },
		]);
	});

	it('resolves valid redirect sources end-to-end in createWebSearchTool and drops unsafe ones', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://example.com/article' } }))
			.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'javascript:alert(1)' } }));
		vi.stubGlobal('fetch', fetchMock);

		const rateLimiter: RateLimiter = {
			acquire: vi.fn().mockResolvedValue(undefined),
			backoffMs: vi.fn(),
			backoffAgent: vi.fn(),
		};
		const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

		const tool = createWebSearchTool({
			model: 'gemini-3.8-flash',
			maxCallsPerRound: 3,
			rateLimiter,
			agentId: 'market',
			logger,
			round: 1,
			budget: new WebSearchBudget(),
		});

		mockRunAsync.mockImplementationOnce(() =>
			yieldEvents([
				{
					errorCode: 'STOP',
					content: { parts: [{ text: 'Market grew 20%.' }] },
					groundingMetadata: {
						groundingChunks: [
							{
								web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/ok', title: 'Good Source' },
							},
							{
								web: {
									uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/xss',
									title: 'Unsafe Redirect',
								},
							},
							{ web: { uri: 'http://169.254.169.254/?vertexaisearch.cloud.google.com', title: 'SSRF Attempt' } },
							{ web: { uri: 'javascript:alert(1)', title: 'Unsafe Direct' } },
						],
					},
				},
			]),
		);

		const res = String(await tool.runAsync({ args: { query: 'Market growth 2026' }, toolContext: {} as never }));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(res).toContain('[Good Source](https://example.com/article)');
		expect(res).not.toContain('javascript:alert(1)');
		expect(res).not.toContain('Unsafe Redirect');
		expect(res).not.toContain('Unsafe Direct');
	});
});
