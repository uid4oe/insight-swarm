import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { API_BASE, IS_DEMO_MODE } from "../lib/config";
import {
	initialSSEState,
	parseSSEEventToAction,
	SSE_EVENT_NAMES,
	type SSEAction,
	type SSEState,
	sseReducer,
} from "../lib/sse-reducer";
import type { TaskStatus } from "../lib/types";
import { useEventSourceReconnect } from "./useEventSourceReconnect";

const LIFECYCLE_EVENTS = new Set<string>([
	"task:queued",
	"task:started",
	"task:completed",
	"task:failed",
	"task:cancelled",
]);

function isTerminalStatus(status: TaskStatus): boolean {
	return status === "completed" || status === "failed" || status === "cancelled";
}

function safeParse(raw: string): unknown {
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		console.warn("[SSE] Failed to parse event data:", raw.slice(0, 200));
		return null;
	}
}

interface ScopedSSEState {
	taskId: string | null;
	sse: SSEState;
}

type ScopedSSEAction =
	{ type: "sync-task"; taskId: string | null } | { type: "event"; taskId: string; action: SSEAction };

function scopedSSEReducer(state: ScopedSSEState, msg: ScopedSSEAction): ScopedSSEState {
	if (msg.type === "sync-task") {
		if (state.taskId === msg.taskId) return state;
		return { taskId: msg.taskId, sse: initialSSEState };
	}
	if (state.taskId !== msg.taskId) {
		return { taskId: msg.taskId, sse: sseReducer(initialSSEState, msg.action) };
	}
	return { taskId: state.taskId, sse: sseReducer(state.sse, msg.action) };
}

export function useTaskSSE(taskId: string | null, isRunning: boolean): SSEState & { connected: boolean } {
	const [scoped, dispatchScoped] = useReducer(scopedSSEReducer, { taskId, sse: initialSSEState });
	const [connectedTaskId, setConnectedTaskId] = useState<string | null>(null);
	const reconnect = useEventSourceReconnect();
	const seqRef = useRef(0);

	const effectiveState = scoped.taskId === taskId ? scoped.sse : initialSSEState;
	const connected = taskId !== null && connectedTaskId === taskId;
	const statusRef = useRef(effectiveState.status);
	statusRef.current = effectiveState.status;

	useEffect(() => {
		dispatchScoped({ type: "sync-task", taskId });
		setConnectedTaskId((prev) => (prev === taskId ? prev : null));
	}, [taskId]);

	const connectSSE = useCallback(
		(tid: string) => {
			if (IS_DEMO_MODE) return;

			const es = reconnect.open(`${API_BASE}/api/tasks/${encodeURIComponent(tid)}/events`);
			const dispatchEvent = (action: SSEAction) => dispatchScoped({ type: "event", taskId: tid, action });

			for (const eventName of SSE_EVENT_NAMES) {
				const isLifecycle = LIFECYCLE_EVENTS.has(eventName);
				es.addEventListener(eventName, (e) => {
					if (!reconnect.isActive(es)) return;
					const data = isLifecycle ? null : safeParse(e.data);
					if (!isLifecycle && data === null) return;
					const action = parseSSEEventToAction(eventName, data, seqRef.current++);
					if (!action) return;

					if (action.type === "snapshot") {
						if (isTerminalStatus(action.payload.status)) {
							statusRef.current = action.payload.status;
						}
						setConnectedTaskId(tid);
						reconnect.resetRetries();
					} else if (action.type === "task:completed") {
						statusRef.current = "completed";
					} else if (action.type === "task:failed") {
						statusRef.current = "failed";
					} else if (action.type === "task:cancelled") {
						statusRef.current = "cancelled";
					}
					dispatchEvent(action);
				});
			}

			es.onerror = () => {
				if (!reconnect.isActive(es)) return;
				setConnectedTaskId((prev) => (prev === tid ? null : prev));

				if (isTerminalStatus(statusRef.current)) {
					reconnect.close();
					return;
				}
				reconnect.scheduleReconnect(() => connectSSE(tid));
			};
		},
		[reconnect],
	);

	useEffect(() => {
		if (IS_DEMO_MODE || !taskId || !isRunning) return;

		reconnect.resetRetries();
		connectSSE(taskId);

		return () => {
			reconnect.close();
			setConnectedTaskId((prev) => (prev === taskId ? null : prev));
		};
	}, [taskId, isRunning, connectSSE, reconnect]);

	return { ...effectiveState, connected };
}
