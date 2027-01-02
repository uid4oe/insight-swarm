/// <reference types="vite/client" />

interface ImportMetaEnv {
	/** Backend API URL — empty in dev (Vite proxy) or standalone static Demo Mode. */
	readonly VITE_API_URL?: string;
	/** Set to "true" to force standalone static Demo Mode during local development. */
	readonly VITE_DEMO_MODE?: string;
}

interface ImportMeta {
	readonly env: ImportMetaEnv;
}
