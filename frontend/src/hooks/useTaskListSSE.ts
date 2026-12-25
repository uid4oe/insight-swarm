import { useCallback, useEffect, useRef, useState } from "react";
import { fetchTasks } from "../lib/api";
import { API_BASE, IS_DEMO_MODE } from "../lib/config";
import { FLAGSHIP_DEMO_ID, loadDemoIndex, toDemoTaskSummaries } from "../lib/demo-source";
import { parseRouteState, parseTaskIdFromURL } from "../lib/router";
import { useAppStore } from "../lib/store";
import { showToast } from "../lib/toast";
import type { TaskSummary } from "../lib/types";
import { useEventSourceReconnect } from "./useEventSourceReconnect";

const ERROR_THRESHOLD = 3;

export interface TaskListStatus {
	pollError: boolean;
	initialLoaded: boolean;
	loadFailed: boolean;
	retry: () => void;
}

/**
 * Subscribe to task list updates.
 * - Demo Mode: loads static recorded runs from /demo-runs/index.json (zero /api/* calls)
 *   and auto-selects the flagship demo run when landing on `/`.
 * - Live Mode: fetches GET /api/tasks and opens SSE stream GET /api/events.
 */
export function useTaskListSSE(): TaskListStatus {
	const [pollError, setPollError] = useState(false);
	const [initialLoaded, setInitialLoaded] = useState(false);
	const [initialFetchFailed, setInitialFetchFailed] = useState(false);
	const [retryKey, setRetryKey] = useState(0);
	const hasTasks = useAppStore((s) => s.tasks.length > 0);
	const reconnect = useEventSourceReconnect();
	const prevStatusRef = useRef<Record<string, string>>({});
	const sseReadyRef = useRef(false);

	const applyTasks = useCallback((tasks: TaskSummary[]) => {
		for (const task of tasks) {
			const prev = prevStatusRef.current[task.taskId];
			if ((prev === "running" || prev === "queued") && task.status === "completed") {
				showToast(`"${task.title}" — analysis complete`, "success");
			} else if ((prev === "running" || prev === "queued") && task.status === "failed") {
				showToast(`"${task.title}" — analysis failed`, "error");
			}
			prevStatusRef.current[task.taskId] = task.status;
		}
		useAppStore.getState().setTasks(tasks);
	}, []);

	const retry = useCallback(() => {
		setPollError(false);
		setInitialFetchFailed(false);
		if (useAppStore.getState().tasks.length === 0) {
			setInitialLoaded(false);
		}
		setRetryKey((k) => k + 1);
	}, []);

	const connectSSE = useCallback(() => {
		if (IS_DEMO_MODE) return;

		const es = reconnect.open(`${API_BASE}/api/events`);

		es.addEventListener("tasks", (e) => {
			if (!reconnect.isActive(es)) return;
			try {
				const tasks = JSON.parse(e.data) as TaskSummary[];
				const wasFirstSnapshot = !sseReadyRef.current;
				sseReadyRef.current = true;
				reconnect.resetRetries();
				setPollError(false);
				setInitialFetchFailed(false);
				setInitialLoaded(true);
				applyTasks(tasks);

				if (wasFirstSnapshot) {
					const urlTaskId = parseTaskIdFromURL();
					const state = useAppStore.getState();
					if (urlTaskId && state.selectedTaskId !== urlTaskId) {
						useAppStore.setState({ selectedTaskId: urlTaskId });
					}
				}
			} catch {
				console.warn("[GlobalSSE] Failed to parse tasks event");
			}
		});

		es.onerror = () => {
			if (!reconnect.isActive(es)) return;
			const attempt = reconnect.scheduleReconnect(connectSSE);
			if (attempt >= ERROR_THRESHOLD) {
				setPollError(true);
			}
		};
	}, [applyTasks, reconnect]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: retryKey intentionally re-triggers fetch and SSE reconnect
	useEffect(() => {
		const controller = new AbortController();

		if (IS_DEMO_MODE) {
			loadDemoIndex(controller.signal)
				.then((entries) => {
					if (controller.signal.aborted) return;
					const tasks = toDemoTaskSummaries(entries);
					const store = useAppStore.getState();
					store.setDemoEntries(entries);
					store.setTasks(tasks);

					const route = parseRouteState();
					const urlTaskId = route.taskId;
					if (urlTaskId) {
						const matched = entries.find((e) => e.id === urlTaskId || e.metadata.taskId === urlTaskId);
						if (matched) {
							store.selectTask(matched.id, { replaceURL: true });
						}
					} else if (!route.isInvalidTaskPath && tasks.length > 0 && !store.selectedTaskId) {
						const flagship = tasks.find((t) => t.taskId === FLAGSHIP_DEMO_ID) ?? tasks[0];
						store.selectTask(flagship.taskId, { replaceURL: true });
					}
					setPollError(false);
					setInitialFetchFailed(false);
					setInitialLoaded(true);
				})
				.catch((e) => {
					if (controller.signal.aborted || (e instanceof DOMException && e.name === "AbortError")) return;
					setPollError(true);
					setInitialFetchFailed(true);
					setInitialLoaded(true);
				});
			return () => controller.abort();
		}

		sseReadyRef.current = false;
		reconnect.resetRetries();

		fetchTasks(controller.signal)
			.then((tasks) => {
				if (controller.signal.aborted || sseReadyRef.current) return;
				applyTasks(tasks);
				setPollError(false);
				setInitialFetchFailed(false);
				setInitialLoaded(true);

				const urlTaskId = parseTaskIdFromURL();
				const state = useAppStore.getState();
				if (urlTaskId && state.selectedTaskId !== urlTaskId) {
					useAppStore.setState({ selectedTaskId: urlTaskId });
				}
			})
			.catch((e) => {
				if (controller.signal.aborted || (e instanceof DOMException && e.name === "AbortError")) return;
				if (sseReadyRef.current) return;
				setPollError(true);
				setInitialFetchFailed(true);
				setInitialLoaded(true);
			});

		connectSSE();

		return () => {
			controller.abort();
			reconnect.close();
		};
	}, [connectSSE, applyTasks, reconnect, retryKey]);

	const loadFailed = initialFetchFailed && !hasTasks;
	return { pollError, initialLoaded, loadFailed, retry };
}
