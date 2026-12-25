import { afterEach, describe, expect, it, vi } from "vitest";
import {
	askFollowup,
	cancelTask,
	createTask,
	fetchTaskState,
	fetchTaskSummary,
	fetchTasks,
	fetchThesisDetail,
	isAbortError,
	requestTaskSummary,
} from "./api";

describe("api", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("extracts JSON error messages and falls back with HTTP status for HTML, text, or empty JSON errors", async () => {
		const fetchMock = vi.spyOn(globalThis, "fetch");

		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ error: "  Prompt is too long  " }), {
				status: 400,
				headers: { "Content-Type": "application/json" },
			}),
		);
		await expect(createTask("x")).rejects.toThrow("Prompt is too long");

		fetchMock.mockResolvedValueOnce(
			new Response("<html><body>502 Bad Gateway</body></html>", {
				status: 502,
				headers: { "Content-Type": "text/html" },
			}),
		);
		await expect(fetchTasks()).rejects.toThrow("Failed to fetch tasks (502)");

		fetchMock.mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));
		await expect(fetchTaskState("t-1")).rejects.toThrow("Failed to fetch task (503)");

		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ error: "   " }), {
				status: 422,
				headers: { "Content-Type": "application/json" },
			}),
		);
		await expect(askFollowup("t-1", "Why?")).rejects.toThrow("Failed to get answer (422)");

		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify(null), {
				status: 500,
				headers: { "Content-Type": "application/json" },
			}),
		);
		await expect(requestTaskSummary("t-1")).rejects.toThrow("Summary generation failed (500)");
	});

	it("encodes task and thesis IDs safely with encodeURIComponent", async () => {
		const fetchMock = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));

		const weirdTaskId = "task/a?b#c d";
		const weirdThesisId = "thesis/1?x=2#y";
		const encTask = encodeURIComponent(weirdTaskId);
		const encThesis = encodeURIComponent(weirdThesisId);

		await fetchTaskState(weirdTaskId);
		expect(fetchMock).toHaveBeenLastCalledWith(`/api/tasks/${encTask}`, { signal: undefined });

		await fetchThesisDetail(weirdTaskId, weirdThesisId);
		expect(fetchMock).toHaveBeenLastCalledWith(`/api/tasks/${encTask}/theses/${encThesis}`, { signal: undefined });

		await fetchTaskSummary(weirdTaskId);
		expect(fetchMock).toHaveBeenLastCalledWith(`/api/tasks/${encTask}/summary`, { signal: undefined });

		await requestTaskSummary(weirdTaskId);
		expect(fetchMock).toHaveBeenLastCalledWith(`/api/tasks/${encTask}/summary`, { method: "POST", signal: undefined });

		await cancelTask(weirdTaskId);
		expect(fetchMock).toHaveBeenLastCalledWith(`/api/tasks/${encTask}/cancel`, { method: "POST", signal: undefined });

		await askFollowup(weirdTaskId, "What happened?");
		expect(fetchMock).toHaveBeenLastCalledWith(`/api/tasks/${encTask}/followup`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ question: "What happened?" }),
			signal: undefined,
		});
	});

	it("passes through 404 JSON responses in fetchTaskSummary and throws on other non-OK statuses", async () => {
		const fetchMock = vi.spyOn(globalThis, "fetch");

		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ status: "not_generated" }), {
				status: 404,
				headers: { "Content-Type": "application/json" },
			}),
		);
		await expect(fetchTaskSummary("task-404")).resolves.toEqual({ status: "not_generated" });

		fetchMock.mockResolvedValueOnce(
			new Response(JSON.stringify({ error: "Database unavailable" }), {
				status: 500,
				headers: { "Content-Type": "application/json" },
			}),
		);
		await expect(fetchTaskSummary("task-500")).rejects.toThrow("Database unavailable");
	});

	it("forwards AbortSignal across all API functions including cancelTask and omits empty selectedAgents", async () => {
		const fetchMock = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async () => new Response(JSON.stringify({ taskId: "t-1", answer: "ok" }), { status: 200 }));
		const controller = new AbortController();
		const { signal } = controller;

		await createTask("Analyze target", [], signal);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/tasks", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ prompt: "Analyze target" }),
			signal,
		});

		await createTask("Analyze target", ["financial", "legal"], signal);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/tasks", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ prompt: "Analyze target", selectedAgents: ["financial", "legal"] }),
			signal,
		});

		await fetchTasks(signal);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/tasks", { signal });

		await fetchTaskState("t-1", signal);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/tasks/t-1", { signal });

		await fetchThesisDetail("t-1", "th-1", signal);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/tasks/t-1/theses/th-1", { signal });

		await fetchTaskSummary("t-1", signal);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/tasks/t-1/summary", { signal });

		await requestTaskSummary("t-1", signal);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/tasks/t-1/summary", { method: "POST", signal });

		await cancelTask("t-1", signal);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/tasks/t-1/cancel", { method: "POST", signal });

		await askFollowup("t-1", "Risks?", signal);
		expect(fetchMock).toHaveBeenLastCalledWith("/api/tasks/t-1/followup", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ question: "Risks?" }),
			signal,
		});
	});

	it("identifies abort errors across AbortSignal, DOMException, Error, and plain abort objects", () => {
		const controller = new AbortController();
		expect(isAbortError(new Error("boom"), controller.signal)).toBe(false);
		controller.abort("navigated");
		expect(isAbortError("navigated", controller.signal)).toBe(true);

		expect(isAbortError(new DOMException("Aborted", "AbortError"))).toBe(true);
		expect(isAbortError(new DOMException("Insecure", "SecurityError"))).toBe(false);
		expect(isAbortError(Object.assign(new Error("Aborted"), { name: "AbortError" }))).toBe(true);
		expect(isAbortError({ name: "AbortError" })).toBe(true);
		expect(isAbortError(new Error("Network error"))).toBe(false);
		expect(isAbortError(null)).toBe(false);
		expect(isAbortError(undefined)).toBe(false);
		expect(isAbortError("AbortError")).toBe(false);
	});
});
