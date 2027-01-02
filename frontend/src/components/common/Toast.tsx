import { useEffect, useRef, useState } from "react";
import { subscribeToasts, type ToastMessage } from "../../lib/toast";
import { CloseIcon } from "./Icons";

const MAX_TOASTS = 3;

const TYPE_STYLES = {
	success: "toast-success",
	error: "toast-error",
	info: "toast-info",
} as const;

export function ToastContainer() {
	const [toasts, setToasts] = useState<ToastMessage[]>([]);
	const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

	useEffect(() => {
		const timers = timersRef.current;
		const handler = (t: ToastMessage) => {
			const timer = setTimeout(() => {
				timers.delete(t.id);
				setToasts((prev) => prev.filter((x) => x.id !== t.id));
			}, 4000);
			timers.set(t.id, timer);
			setToasts((prev) => {
				const next = [...prev, t];
				if (next.length <= MAX_TOASTS) return next;
				const evicted = next.slice(0, next.length - MAX_TOASTS);
				for (const old of evicted) {
					const oldTimer = timers.get(old.id);
					if (oldTimer) {
						clearTimeout(oldTimer);
						timers.delete(old.id);
					}
				}
				return next.slice(-MAX_TOASTS);
			});
		};
		const unsubscribe = subscribeToasts(handler);
		return () => {
			unsubscribe();
			for (const timer of timers.values()) clearTimeout(timer);
			timers.clear();
		};
	}, []);

	const dismiss = (id: number) => {
		const timer = timersRef.current.get(id);
		if (timer) {
			clearTimeout(timer);
			timersRef.current.delete(id);
		}
		setToasts((prev) => prev.filter((x) => x.id !== id));
	};

	return (
		<div className="pointer-events-none fixed inset-x-4 bottom-20 z-[100] flex flex-col gap-3 sm:right-5 sm:bottom-5 sm:left-auto sm:max-w-sm">
			{toasts.map((t) => {
				const isError = t.type === "error";
				return (
					<div
						key={t.id}
						role={isError ? "alert" : "status"}
						aria-live={isError ? "assertive" : "polite"}
						aria-atomic="true"
						className={`pointer-events-auto group flex animate-slide-up items-center gap-3 rounded-lg border px-4 py-3 font-sans text-[13px] shadow-popup backdrop-blur-md ${TYPE_STYLES[t.type]}`}
					>
						<span className="flex-1">{t.text}</span>
						<button
							type="button"
							onClick={() => dismiss(t.id)}
							className="flex min-h-[28px] min-w-[28px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-sm border-none bg-transparent text-current opacity-80 transition-opacity hover:opacity-100"
							aria-label="Dismiss notification"
						>
							<CloseIcon />
						</button>
					</div>
				);
			})}
		</div>
	);
}
