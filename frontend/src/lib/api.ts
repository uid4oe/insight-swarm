import { API_BASE } from "./config";
import type { StructuredSummary, TaskState, TaskSummary, ThesisDetail } from "./types";

/** Returns true when an error or signal represents an aborted request. */
export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	if (typeof DOMException !== "undefined" && err instanceof DOMException && err.name === "AbortError") {
		return true;
	}
	if (err instanceof Error && err.name === "AbortError") {
		return true;
	}
	return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "AbortError";
}

/** Extract a meaningful error message from a failed API response. */
async function apiError(res: Response, fallback: string): Promise<Error> {
	try {
		const body = (await res.json()) as { error?: unknown } | null;
		if (body && typeof body.error === "string" && body.error.trim().length > 0) {
			return new Error(body.error.trim());
		}
		return new Error(`${fallback} (${res.status})`);
	} catch {
		return new Error(`${fallback} (${res.status})`);
	}
}

export async function createTask(
	prompt: string,
	selectedAgents?: string[],
	signal?: AbortSignal,
): Promise<{ taskId: string }> {
	const body: Record<string, unknown> = { prompt };
	if (selectedAgents && selectedAgents.length > 0) {
		body.selectedAgents = selectedAgents;
	}
	const res = await fetch(`${API_BASE}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
		signal,
	});
	if (!res.ok) throw await apiError(res, "Failed to create task");
	return res.json();
}

export async function fetchTasks(signal?: AbortSignal): Promise<TaskSummary[]> {
	const res = await fetch(`${API_BASE}/api/tasks`, { signal });
	if (!res.ok) throw await apiError(res, "Failed to fetch tasks");
	return res.json();
}

export async function fetchTaskState(taskId: string, signal?: AbortSignal): Promise<TaskState> {
	const res = await fetch(`${API_BASE}/api/tasks/${encodeURIComponent(taskId)}`, { signal });
	if (!res.ok) throw await apiError(res, "Failed to fetch task");
	return res.json();
}

export async function fetchThesisDetail(taskId: string, thesisId: string, signal?: AbortSignal): Promise<ThesisDetail> {
	const res = await fetch(
		`${API_BASE}/api/tasks/${encodeURIComponent(taskId)}/theses/${encodeURIComponent(thesisId)}`,
		{ signal },
	);
	if (!res.ok) throw await apiError(res, "Failed to fetch thesis detail");
	return res.json();
}

export type SummaryResponse = { summary: StructuredSummary } | { status: string };

export async function fetchTaskSummary(taskId: string, signal?: AbortSignal): Promise<SummaryResponse> {
	const res = await fetch(`${API_BASE}/api/tasks/${encodeURIComponent(taskId)}/summary`, { signal });
	if (!res.ok && res.status !== 404) throw await apiError(res, "Failed to fetch summary");
	return res.json();
}

export async function requestTaskSummary(taskId: string, signal?: AbortSignal): Promise<SummaryResponse> {
	const res = await fetch(`${API_BASE}/api/tasks/${encodeURIComponent(taskId)}/summary`, { method: "POST", signal });
	if (!res.ok) throw await apiError(res, "Summary generation failed");
	return res.json();
}

export async function cancelTask(taskId: string, signal?: AbortSignal): Promise<void> {
	const res = await fetch(`${API_BASE}/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
		method: "POST",
		signal,
	});
	if (!res.ok) throw await apiError(res, "Failed to cancel task");
}

export async function askFollowup(taskId: string, question: string, signal?: AbortSignal): Promise<{ answer: string }> {
	const res = await fetch(`${API_BASE}/api/tasks/${encodeURIComponent(taskId)}/followup`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ question }),
		signal,
	});
	if (!res.ok) throw await apiError(res, "Failed to get answer");
	return res.json();
}
