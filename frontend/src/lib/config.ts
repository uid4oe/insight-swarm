// ── Runtime configuration ───────────────────────────────────────────────────
// Vite injects VITE_* env vars at build time.
// In dev, the Vite proxy handles /api -> localhost:3000 unless VITE_DEMO_MODE=true.
// In production, empty VITE_API_URL activates standalone static Demo Mode unless VITE_DEMO_MODE=false.

export const API_BASE = import.meta.env.VITE_API_URL ?? "";
export const IS_DEMO_MODE =
	import.meta.env.VITE_DEMO_MODE === "true"
		? true
		: import.meta.env.VITE_DEMO_MODE === "false"
			? false
			: import.meta.env.PROD && !import.meta.env.VITE_API_URL;
