// ── Unified Data Source Seam ─────────────────────────────────────────────────
// Routes all reads and Q&A between static Demo Mode and Live Backend API Mode.

import {
	cancelTask as apiCancelTask,
	createTask as apiCreateTask,
	askFollowup,
	fetchTaskState,
	fetchTaskSummary,
	fetchTasks,
	fetchThesisDetail,
	requestTaskSummary,
	type SummaryResponse,
} from "./api";
import { computeThesisDetail, type ThesisGraphState } from "./compute-thesis-detail";
import { IS_DEMO_MODE } from "./config";
import { loadDemoSnapshot, loadDemoSummary, loadDemoTaskSummaries } from "./demo-source";
import type { StructuredSummary, TaskState, TaskSummary, ThesisDetail } from "./types";

export async function createTask(
	prompt: string,
	selectedAgents?: string[],
	signal?: AbortSignal,
): Promise<{ taskId: string }> {
	if (IS_DEMO_MODE) {
		throw new Error("Live task creation is unavailable in static demo mode");
	}
	return apiCreateTask(prompt, selectedAgents, signal);
}

export async function cancelTask(taskId: string): Promise<void> {
	if (IS_DEMO_MODE) {
		throw new Error("Live task cancellation is unavailable in static demo mode");
	}
	return apiCancelTask(taskId);
}

export async function listTasks(signal?: AbortSignal): Promise<TaskSummary[]> {
	if (IS_DEMO_MODE) return loadDemoTaskSummaries(signal);
	return fetchTasks(signal);
}

export async function loadTaskState(taskId: string, signal?: AbortSignal): Promise<TaskState> {
	if (IS_DEMO_MODE) return loadDemoSnapshot(taskId, signal);
	return fetchTaskState(taskId, signal);
}

export async function loadTaskSummary(taskId: string, signal?: AbortSignal): Promise<SummaryResponse> {
	if (IS_DEMO_MODE) {
		const summary = await loadDemoSummary(taskId, signal);
		return { summary };
	}
	return fetchTaskSummary(taskId, signal);
}

export async function triggerTaskSummary(taskId: string, signal?: AbortSignal): Promise<SummaryResponse> {
	if (IS_DEMO_MODE) {
		const summary = await loadDemoSummary(taskId, signal);
		return { summary };
	}
	return requestTaskSummary(taskId, signal);
}

export class ThesisNotYetRevealedError extends Error {
	constructor(message = "Thesis not yet revealed at current replay step") {
		super(message);
		this.name = "ThesisNotYetRevealedError";
	}
}

export interface LoadThesisDetailOptions {
	allowSnapshotFallback?: boolean;
}

export async function loadThesisDetail(
	taskId: string,
	thesisId: string,
	currentState?: ThesisGraphState | null,
	signal?: AbortSignal,
	options?: LoadThesisDetailOptions,
): Promise<ThesisDetail> {
	if (currentState) {
		const computed = computeThesisDetail(currentState, thesisId);
		if (computed) return computed;
	}
	if (options?.allowSnapshotFallback === false) {
		throw new ThesisNotYetRevealedError();
	}
	if (IS_DEMO_MODE) {
		const snapshot = await loadDemoSnapshot(taskId, signal);
		const computed = computeThesisDetail(snapshot, thesisId);
		if (!computed) throw new Error("Thesis not found in recorded analysis");
		return computed;
	}
	return fetchThesisDetail(taskId, thesisId, signal);
}

export async function submitFollowup(
	taskId: string,
	question: string,
	currentState?: TaskState | null,
	summary?: StructuredSummary | null,
	signal?: AbortSignal,
): Promise<{ answer: string }> {
	if (IS_DEMO_MODE) {
		const state = currentState ?? (await loadDemoSnapshot(taskId, signal));
		const resolvedSummary = summary ?? (await loadDemoSummary(taskId, signal).catch(() => null));
		const { answerOfflineQuestion } = await import("./offline-followup");
		return { answer: answerOfflineQuestion(question, state, resolvedSummary) };
	}
	return askFollowup(taskId, question, signal);
}
