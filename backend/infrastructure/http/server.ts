// ── HTTP Server ──────────────────────────────────────────────────────────────
// Hono application setup, CORS middleware, route registration, and bootstrap.
// This is the infrastructure entry point for the API server mode.

import { existsSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { buildAgentDefinitionMap } from '../../../shared/agent-definitions.js';
import type { AppContainer } from '../../application/container.js';
import { generateAndSaveSummary } from '../../application/summary-service.js';
import { cancelSwarmTask, startSwarmRun } from '../../application/swarm-runner.js';
import { getPool } from '../db/pool.js';
import { getEnv } from '../env.js';
import { RabbitMQConnection } from '../messaging/connection.js';
import { TaskQueue } from '../messaging/task-queue.js';
import { registerFollowupRoutes } from './routes/followup-routes.js';
import { registerGlobalSSERoutes } from './routes/global-sse-routes.js';
import { registerSSERoutes } from './routes/sse-routes.js';
import { registerSummaryRoutes } from './routes/summary-routes.js';
import { registerTaskDetailRoutes } from './routes/task-detail-routes.js';
import { registerTaskRoutes } from './routes/task-routes.js';
import { createTaskRegistry } from './task-registry.js';
import type { RouteDeps, ServerHandle } from './types.js';

const MAX_API_BODY_BYTES = 64 * 1024;
const SPA_CONTENT_SECURITY_POLICY =
	"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

const BASELINE_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
	['X-Content-Type-Options', 'nosniff'],
	['X-Frame-Options', 'DENY'],
	['Referrer-Policy', 'strict-origin-when-cross-origin'],
	['Permissions-Policy', 'camera=(), microphone=(), geolocation=()'],
];

function isApiPath(path: string): boolean {
	return path === '/api' || path.startsWith('/api/');
}

function applyResponseHeaders(c: Context, serveFrontend: boolean): void {
	for (const [key, value] of BASELINE_SECURITY_HEADERS) {
		if (!c.res.headers.has(key)) {
			c.header(key, value);
		}
	}
	if (isApiPath(c.req.path)) {
		if (!c.res.headers.has('cache-control')) {
			c.header('Cache-Control', 'no-store');
		}
	} else if (serveFrontend) {
		const contentType = c.res.headers.get('content-type') ?? '';
		if (contentType.toLowerCase().includes('text/html')) {
			c.header('Cache-Control', 'no-cache');
			c.header('Content-Security-Policy', SPA_CONTENT_SECURITY_POLICY);
		}
	}
}

/** Build the configured Hono app (middleware, error handler, health check, and all API routes). */
export function createApp(
	deps: RouteDeps,
	options: {
		corsOrigin?: string;
		nodeEnv?: string;
		serveFrontend?: boolean;
		frontendDistDir?: string;
		maxGlobalSSEConnections?: number;
		maxTaskSSEConnections?: number;
		maxTaskSSEBufferedEvents?: number;
	} = {},
): Hono {
	const logger = deps.container.createLogger('APIServer');
	const app = new Hono();
	const serveFrontend = Boolean(options.serveFrontend);

	app.onError((err, c) => {
		logger.error('Unhandled HTTP error', err, { method: c.req.method, path: c.req.path });
		for (const [key, value] of BASELINE_SECURITY_HEADERS) {
			c.header(key, value);
		}
		if (isApiPath(c.req.path)) {
			c.header('Cache-Control', 'no-store');
		}
		return c.json({ error: 'Internal server error' }, 500);
	});

	// Baseline HTTP security headers and Cache-Control defaults
	app.use('/*', async (c, next) => {
		for (const [key, value] of BASELINE_SECURITY_HEADERS) {
			c.header(key, value);
		}
		await next();
		applyResponseHeaders(c, serveFrontend);
	});

	// CORS middleware: tighten in production when CORS_ORIGIN is unset
	const parsedOrigins = options.corsOrigin
		?.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	const origin =
		parsedOrigins && parsedOrigins.length > 0 ? parsedOrigins : options.nodeEnv === 'production' ? [] : '*';
	app.use('/*', cors({ origin }));

	// Enforce 64 KB request body cap on all API endpoints
	app.use(
		'/api/*',
		bodyLimit({
			maxSize: MAX_API_BODY_BYTES,
			onError: (c) => c.json({ error: 'Payload too large' }, 413),
		}),
	);

	// Lightweight health check
	app.get('/api/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

	// Register all route groups
	registerTaskRoutes(app, deps);
	registerTaskDetailRoutes(app, deps);
	registerSummaryRoutes(app, deps);
	registerFollowupRoutes(app, deps);
	registerSSERoutes(app, deps, {
		maxConnections: options.maxTaskSSEConnections,
		maxBufferedEvents: options.maxTaskSSEBufferedEvents,
	});
	registerGlobalSSERoutes(app, deps, {
		maxConnections: options.maxGlobalSSEConnections,
	});

	// Keep unknown /api/* paths returning JSON 404 even when the SPA fallback is mounted
	app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

	// Frontend static files (production only — in dev, Vite serves the frontend on port 5173;
	// in Docker deployments nginx serves the SPA so ./frontend/dist is absent in the API image)
	const frontendDistDir = options.frontendDistDir ?? './frontend/dist';
	if (serveFrontend && existsSync(frontendDistDir)) {
		app.get('/*', serveStatic({ root: frontendDistDir }));
		app.get('/*', serveStatic({ root: frontendDistDir, path: 'index.html' })); // SPA fallback
	}

	return app;
}

export async function startServer(container: AppContainer): Promise<ServerHandle> {
	const logger = container.createLogger('APIServer');
	const env = getEnv();
	const pool = getPool();

	// Task registry — tracks live + persisted tasks
	const taskRegistry = await createTaskRegistry(pool, container.createLogger('TaskRegistry'));

	// Task queue — shared RabbitMQ connection + publisher + consumer
	const rabbitConn = await RabbitMQConnection.connect(env.RABBITMQ_URL, container.createLogger('RabbitMQ'));
	const taskQueue = await TaskQueue.create(rabbitConn);

	const deps: RouteDeps = { container, taskRegistry, taskQueue, pool };

	// Start consuming tasks from the queue.
	// All application orchestration lives here — TaskQueue is a pure infra adapter.
	//
	// The handler awaits task.promise so that the RabbitMQ message stays unacked
	// while the task is running. Combined with channel prefetch, this naturally
	// limits the number of concurrent tasks without a separate semaphore.
	// If the process crashes, RabbitMQ re-delivers unacked messages.
	let activeTasks = 0;
	await taskQueue.startConsuming(
		async (msg, retryCount) => {
			// Skip tasks that were cancelled/completed/failed while queued
			const manifest = await taskRegistry.getManifestEntry(msg.taskId);
			if (
				manifest &&
				(manifest.status === 'failed' || manifest.status === 'completed' || manifest.status === 'cancelled')
			) {
				logger.info('Task already finished/cancelled, skipping', { taskId: msg.taskId, status: manifest.status });
				return;
			}

			activeTasks++;
			logger.info('Starting task execution', { taskId: msg.taskId, retryCount, activeTasks });

			try {
				const task = await startSwarmRun(container, msg.taskId, msg.prompt, {
					selectedAgents: msg.selectedAgents,
					customAgents: msg.customAgents,
				});
				taskRegistry.add(task);
				taskRegistry.notifyChange();

				// Handle cancellations that arrived during the startup window before taskRegistry.add()
				const latestAfterStart = await taskRegistry.getManifestEntry(msg.taskId);
				if (latestAfterStart?.status === 'cancelled') {
					logger.info('Task cancelled during startup window, stopping live agents', { taskId: msg.taskId });
					await cancelSwarmTask(task, container, logger);
					taskRegistry.notifyChange();
				}

				// Build combined agent definition map for summary generation (built-in + custom)
				const agentDefMap = buildAgentDefinitionMap(msg.customAgents);

				// Auto-generate summary on completion (fire-and-forget), skipping cancelled tasks
				task.promise
					.then(
						async () => {
							const latest = await taskRegistry.getManifestEntry(msg.taskId);
							if (latest?.status === 'cancelled') {
								logger.info('Skipping auto-summary for cancelled task', { taskId: msg.taskId });
								return;
							}
							const db = container.openKnowledgeGraph(msg.taskId);
							return generateAndSaveSummary(
								db,
								container.config.geminiModel,
								task.prompt,
								logger,
								msg.taskId,
								agentDefMap,
								{
									rateLimiter: container.rateLimiter,
									circuitBreaker: container.circuitBreaker,
								},
							);
						},
						() => {}, // swarm failure — logged by swarm-runner
					)
					.catch((err) =>
						logger.warn('Auto-summary generation failed', {
							taskId: msg.taskId,
							error: err instanceof Error ? err.message : String(err),
						}),
					);

				// Wait for the task to finish before returning. The TaskQueue acks the
				// message when the handler returns, so prefetch limits concurrent tasks.
				// Errors are handled by swarm-runner (DB status set to 'failed');
				// we catch here to prevent the TaskQueue from treating it as a handler
				// failure (which would trigger DLX retry for an already-running task).
				await task.promise.catch(() => {});
			} finally {
				activeTasks--;
				taskRegistry.notifyChange();
			}
			logger.info('Task finished, acking queue message', { taskId: msg.taskId, activeTasks });
		},
		{
			onRetry: (taskId, retryCount) => taskRegistry.updateTaskForRetry(taskId, retryCount),
			onDeadLetter: (taskId, retryCount) => taskRegistry.markTaskFailed(taskId, retryCount),
		},
	);

	const app = createApp(deps, {
		corsOrigin: env.CORS_ORIGIN,
		nodeEnv: env.NODE_ENV,
		serveFrontend: env.NODE_ENV !== 'development',
	});

	const httpServer = serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
		logger.info(`API server running on http://localhost:${info.port}`);
	});

	const close = async () => {
		const closePromise = new Promise<void>((resolve) => {
			httpServer.close(() => resolve());
		});
		if ('closeIdleConnections' in httpServer) {
			httpServer.closeIdleConnections();
		}
		// Allow brief drain for short requests, then sever long-lived SSE streams
		// so graceful shutdown cannot hang indefinitely.
		const forceCloseTimer = setTimeout(() => {
			if ('closeAllConnections' in httpServer) {
				httpServer.closeAllConnections();
			}
		}, 2_000);
		forceCloseTimer.unref?.();
		await closePromise;
		clearTimeout(forceCloseTimer);

		// Stop accepting new queued tasks before cancelling in-flight tasks so no
		// queued delivery can start mid-shutdown.
		await taskQueue.close();

		const liveTasks = taskRegistry.getLiveTasks();
		if (liveTasks.length > 0) {
			logger.info(`Stopping ${liveTasks.length} active task(s) for shutdown`);
			await Promise.allSettled(liveTasks.map((t) => cancelSwarmTask(t, container, logger)));
		}
	};

	return { taskQueue, close };
}
