import { GoogleGenAI } from '@google/genai';
import { type CircuitBreakerPort, CircuitOpenError } from '../../domain/ports/circuit-breaker.js';
import type { EmbeddingPort } from '../../domain/ports/embedding.js';
import type { RateLimiter } from '../../domain/ports/rate-limiter.js';
import { getEnv } from '../env.js';
import { createLogger } from '../resilience/logger.js';

const EMBEDDING_TIMEOUT_MS = 15_000;

export class EmbeddingService implements EmbeddingPort {
	private ai: GoogleGenAI;
	private logger = createLogger('EmbeddingService');
	private rateLimiter?: RateLimiter;
	private circuitBreaker?: CircuitBreakerPort;
	private timeoutMs: number;
	private static MODEL = 'gemini-embedding-001';
	/** Truncated output dimensionality — matches the pgvector column definition. */
	private static DIMENSIONS = 768;

	constructor(options?: {
		rateLimiter?: RateLimiter;
		circuitBreaker?: CircuitBreakerPort;
		timeoutMs?: number;
	}) {
		const env = getEnv();
		this.ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
		this.rateLimiter = options?.rateLimiter;
		this.circuitBreaker = options?.circuitBreaker;
		this.timeoutMs = options?.timeoutMs ?? EMBEDDING_TIMEOUT_MS;
	}

	/**
	 * Generate a 768-dimensional embedding for the given text.
	 * Uses Matryoshka Representation Learning to truncate from native 3072-d.
	 */
	async generateEmbedding(text: string): Promise<number[]> {
		let circuitChecked = false;
		try {
			this.circuitBreaker?.check();
			circuitChecked = true;
			await this.rateLimiter?.acquire();

			const response = await this.ai.models.embedContent({
				model: EmbeddingService.MODEL,
				contents: text,
				config: {
					outputDimensionality: EmbeddingService.DIMENSIONS,
					abortSignal: AbortSignal.timeout(this.timeoutMs),
				},
			});
			const embedding = response.embeddings?.[0]?.values;
			if (!embedding) {
				throw new Error('No embedding returned from API');
			}
			this.circuitBreaker?.recordSuccess();
			return embedding;
		} catch (err) {
			if (!(err instanceof CircuitOpenError) && circuitChecked) {
				this.circuitBreaker?.recordFailure();
			}
			this.logger.error('Failed to generate embedding, finding will be stored without vector', err, {
				textSnippet: text.slice(0, 100),
			});
			return [];
		}
	}
}
