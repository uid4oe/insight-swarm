// ── Static Demo Data Loader ──────────────────────────────────────────────────
// Serves recorded 5-agent analyses strictly from /demo-runs/** with in-memory caching.
// Zero /api/* requests are ever issued.

import { asArray, isRecord, normalizeStructuredSummary, normalizeTaskState } from "./normalize";
import type { RecordedSSEEvent } from "./sse-reducer";
import type { StructuredSummary, TaskState, TaskSummary } from "./types";

function normalizeDemoIndexEntry(raw: unknown): DemoRunIndexEntry | null {
	if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.trim().length === 0 || !isRecord(raw.metadata)) {
		return null;
	}
	const meta = raw.metadata;
	return {
		...(raw as unknown as DemoRunIndexEntry),
		id: raw.id,
		metadata: {
			taskId: typeof meta.taskId === "string" ? meta.taskId : raw.id,
			prompt: typeof meta.prompt === "string" ? meta.prompt : "",
			recordedAt: typeof meta.recordedAt === "string" ? meta.recordedAt : "",
			eventCount: typeof meta.eventCount === "number" && Number.isFinite(meta.eventCount) ? meta.eventCount : 0,
			selectedAgents: asArray<unknown>(meta.selectedAgents).filter((a): a is string => typeof a === "string"),
		},
	};
}

function normalizeDemoSnapshot(slug: string, raw: unknown): TaskState {
	if (!isRecord(raw)) {
		throw new Error(`Invalid demo analysis payload for "${slug}"`);
	}
	return normalizeTaskState(raw, { taskIdOverride: slug });
}

function normalizeDemoSummary(slug: string, raw: unknown): StructuredSummary {
	const normalized = normalizeStructuredSummary(raw, { unwrapEnvelope: true });
	if (!normalized) {
		throw new Error(`Invalid demo summary payload for "${slug}"`);
	}
	return normalized;
}

export const FLAGSHIP_DEMO_ID = "openai-acquisition";

export interface DemoRunIndexEntry {
	id: string;
	metadata: {
		taskId: string;
		prompt: string;
		recordedAt: string;
		eventCount: number;
		selectedAgents: string[];
	};
	title?: string;
	headline?: string;
	startedAt?: string;
	completedAt?: string;
	stats?: {
		findings: number;
		connections: number;
		theses: number;
		rounds: number;
	};
}

let cacheEpoch = 0;
const clearListeners = new Set<() => void>();
const resetLoaderCaches: Array<() => void> = [];

function createAbortError(signal: AbortSignal): unknown {
	if (signal.reason !== undefined) return signal.reason;
	return typeof DOMException !== "undefined"
		? new DOMException("The operation was aborted.", "AbortError")
		: Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
}

function withAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(createAbortError(signal));

	return new Promise<T>((resolve, reject) => {
		const onAbort = () => {
			reject(createAbortError(signal));
		};
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(err) => {
				signal.removeEventListener("abort", onAbort);
				reject(err);
			},
		);
	});
}

function createCachedDemoLoader<T>(fetcher: (key: string) => Promise<T>) {
	const cache = new Map<string, T>();
	const inFlight = new Map<string, Promise<T>>();
	resetLoaderCaches.push(() => {
		cache.clear();
		inFlight.clear();
	});

	return (key: string, signal?: AbortSignal): Promise<T> => {
		if (signal?.aborted) return Promise.reject(createAbortError(signal));
		const cached = cache.get(key);
		if (cached !== undefined) return Promise.resolve(cached);

		let promise = inFlight.get(key);
		if (!promise) {
			const epoch = cacheEpoch;
			promise = fetcher(key)
				.then((value) => {
					if (epoch === cacheEpoch) cache.set(key, value);
					return value;
				})
				.finally(() => {
					if (epoch === cacheEpoch) inFlight.delete(key);
				});
			inFlight.set(key, promise);
		}
		return withAbortSignal(promise, signal);
	};
}

export function onClearDemoCache(listener: () => void): () => void {
	clearListeners.add(listener);
	return () => {
		clearListeners.delete(listener);
	};
}

export function clearDemoCache(): void {
	cacheEpoch++;
	for (const reset of resetLoaderCaches) reset();
	for (const listener of clearListeners) listener();
}

const demoIndexLoader = createCachedDemoLoader<DemoRunIndexEntry[]>(async () => {
	const res = await fetch("/demo-runs/index.json");
	if (!res.ok) throw new Error(`Failed to load demo runs index (${res.status})`);
	const raw = (await res.json()) as unknown;
	if (!Array.isArray(raw)) throw new Error("Invalid demo runs index payload");
	return raw.map(normalizeDemoIndexEntry).filter((entry): entry is DemoRunIndexEntry => entry !== null);
});

const demoSnapshotLoader = createCachedDemoLoader<TaskState>(async (slug) => {
	const res = await fetch(`/demo-runs/${encodeURIComponent(slug)}/snapshot.json`);
	if (!res.ok) throw new Error(`Demo analysis "${slug}" not found`);
	const raw = (await res.json()) as unknown;
	return normalizeDemoSnapshot(slug, raw);
});

const demoSummaryLoader = createCachedDemoLoader<StructuredSummary>(async (slug) => {
	const res = await fetch(`/demo-runs/${encodeURIComponent(slug)}/summary.json`);
	if (!res.ok) throw new Error(`Demo summary for "${slug}" not found`);
	const raw = (await res.json()) as unknown;
	return normalizeDemoSummary(slug, raw);
});

const demoEventsLoader = createCachedDemoLoader<RecordedSSEEvent[]>(async (slug) => {
	const res = await fetch(`/demo-runs/${encodeURIComponent(slug)}/sse-events.jsonl`);
	if (!res.ok) throw new Error(`Demo replay stream for "${slug}" not found`);
	const text = await res.text();
	const events: RecordedSSEEvent[] = [];
	let lastT = 0;
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (isRecord(parsed) && typeof parsed.event === "string") {
				const rawT = parsed.t;
				const t = typeof rawT === "number" && Number.isFinite(rawT) && rawT >= 0 ? rawT : lastT;
				lastT = t;
				events.push({
					event: parsed.event,
					data: parsed.data,
					t,
				});
			}
		} catch {
			// Skip malformed lines gracefully
		}
	}
	return events;
});

export function loadDemoIndex(signal?: AbortSignal): Promise<DemoRunIndexEntry[]> {
	return demoIndexLoader("index", signal);
}

/** Resolve either a slug ("openai-acquisition") or recorded UUID to its canonical demo slug. */
export async function resolveDemoSlug(idOrUuid: string, signal?: AbortSignal): Promise<string | null> {
	const entries = await loadDemoIndex(signal);
	const match = entries.find((e) => e.id === idOrUuid || e.metadata.taskId === idOrUuid);
	return match?.id ?? null;
}

export function toDemoTaskSummaries(entries: DemoRunIndexEntry[]): TaskSummary[] {
	return entries.map((entry) => ({
		taskId: entry.id,
		prompt: entry.metadata.prompt,
		title: entry.title ?? entry.metadata.prompt,
		selectedAgents: entry.metadata.selectedAgents,
		status: "completed",
		startedAt: entry.startedAt ?? entry.metadata.recordedAt,
		completedAt: entry.completedAt ?? entry.metadata.recordedAt,
	}));
}

export async function loadDemoTaskSummaries(signal?: AbortSignal): Promise<TaskSummary[]> {
	const entries = await loadDemoIndex(signal);
	return toDemoTaskSummaries(entries);
}

export async function loadDemoSnapshot(taskId: string, signal?: AbortSignal): Promise<TaskState> {
	const slug = await resolveDemoSlug(taskId, signal);
	if (!slug) throw new Error(`Demo analysis "${taskId}" not found`);
	return demoSnapshotLoader(slug, signal);
}

export async function loadDemoSummary(taskId: string, signal?: AbortSignal): Promise<StructuredSummary> {
	const slug = await resolveDemoSlug(taskId, signal);
	if (!slug) throw new Error(`Demo summary for "${taskId}" not found`);
	return demoSummaryLoader(slug, signal);
}

export async function loadDemoEvents(taskId: string, signal?: AbortSignal): Promise<RecordedSSEEvent[]> {
	const slug = await resolveDemoSlug(taskId, signal);
	if (!slug) throw new Error(`Demo replay stream for "${taskId}" not found`);
	return demoEventsLoader(slug, signal);
}
