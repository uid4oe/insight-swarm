export interface ToastMessage {
	id: number;
	text: string;
	type: "success" | "error" | "info";
}

let toastId = 0;
const listeners = new Set<(toast: ToastMessage) => void>();

export function showToast(text: string, type: ToastMessage["type"] = "info"): void {
	const msg: ToastMessage = { id: ++toastId, text, type };
	for (const fn of listeners) fn(msg);
}

export function subscribeToasts(listener: (toast: ToastMessage) => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
