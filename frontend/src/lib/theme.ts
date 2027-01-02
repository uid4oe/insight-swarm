export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "insight-swarm-theme";

export const THEME_COLORS: Record<Theme, string> = {
	dark: "#070709",
	light: "#faf9f7",
};

type ThemeListener = () => void;

const listeners = new Set<ThemeListener>();
let currentTheme: Theme | null = null;
let hasExplicitPreference = false;
let listenersBound = false;
let unbindWindowListeners: (() => void) | null = null;

function getSafeLocalStorage(): Storage | null {
	if (typeof window === "undefined") return null;
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

export function parseTheme(value: unknown): Theme | null {
	return value === "light" || value === "dark" ? value : null;
}

export function readStoredTheme(storage?: Pick<Storage, "getItem"> | null): Theme | null {
	try {
		const target = storage === undefined ? getSafeLocalStorage() : storage;
		if (!target) return null;
		return parseTheme(target.getItem(THEME_STORAGE_KEY));
	} catch {
		return null;
	}
}

export function writeStoredTheme(theme: Theme, storage?: Pick<Storage, "setItem"> | null): boolean {
	try {
		const target = storage === undefined ? getSafeLocalStorage() : storage;
		if (!target) return false;
		target.setItem(THEME_STORAGE_KEY, theme);
		return true;
	} catch {
		return false;
	}
}

export function getSystemTheme(
	win: Pick<Window, "matchMedia"> | undefined = typeof window !== "undefined" ? window : undefined,
): Theme {
	if (!win || typeof win.matchMedia !== "function") return "dark";
	try {
		if (win.matchMedia("(prefers-color-scheme: light)").matches) return "light";
		if (win.matchMedia("(prefers-color-scheme: dark)").matches) return "dark";
	} catch {
		// Fall back to dark when matchMedia throws.
	}
	return "dark";
}

export function resolveInitialTheme(options?: {
	storage?: Pick<Storage, "getItem"> | null;
	win?: Pick<Window, "matchMedia">;
}): Theme {
	const stored = readStoredTheme(options?.storage);
	if (stored) return stored;
	return getSystemTheme(options?.win);
}

export function applyThemeToDocument(
	theme: Theme,
	doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): void {
	if (!doc?.documentElement) return;
	const root = doc.documentElement;
	root.setAttribute("data-theme", theme);
	root.classList.toggle("dark", theme === "dark");
	root.style.colorScheme = theme;
	const meta = doc.querySelector('meta[name="theme-color"]');
	if (meta) {
		meta.setAttribute("content", THEME_COLORS[theme]);
	}
}

function notifyListeners(): void {
	for (const listener of listeners) {
		listener();
	}
}

function commitTheme(theme: Theme): Theme {
	const changed = currentTheme !== theme;
	currentTheme = theme;
	applyThemeToDocument(theme);
	if (changed) {
		notifyListeners();
	}
	return theme;
}

export function getActiveTheme(): Theme {
	if (currentTheme !== null) return currentTheme;
	if (typeof document !== "undefined") {
		const fromDom = parseTheme(document.documentElement?.getAttribute("data-theme"));
		if (fromDom) {
			currentTheme = fromDom;
			return fromDom;
		}
	}
	currentTheme = resolveInitialTheme();
	return currentTheme;
}

export function setTheme(theme: Theme): Theme {
	hasExplicitPreference = true;
	writeStoredTheme(theme);
	return commitTheme(theme);
}

export function toggleTheme(): Theme {
	const next: Theme = getActiveTheme() === "dark" ? "light" : "dark";
	return setTheme(next);
}

function bindWindowListeners(): () => void {
	if (typeof window === "undefined") return () => {};
	if (listenersBound && unbindWindowListeners) return unbindWindowListeners;

	const handleStorage = (event: StorageEvent) => {
		const local = getSafeLocalStorage();
		if (!local || event.storageArea !== local) return;
		if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
		if (event.key === THEME_STORAGE_KEY) {
			const parsed = parseTheme(event.newValue);
			hasExplicitPreference = parsed !== null;
			commitTheme(parsed ?? getSystemTheme());
			return;
		}
		const stored = readStoredTheme(local);
		hasExplicitPreference = stored !== null;
		commitTheme(stored ?? getSystemTheme());
	};

	window.addEventListener("storage", handleStorage);

	let mediaQuery: MediaQueryList | null = null;
	const handleMediaChange = () => {
		if (hasExplicitPreference || readStoredTheme() !== null) return;
		commitTheme(getSystemTheme());
	};

	if (typeof window.matchMedia === "function") {
		try {
			mediaQuery = window.matchMedia("(prefers-color-scheme: light)");
			if (typeof mediaQuery.addEventListener === "function") {
				mediaQuery.addEventListener("change", handleMediaChange);
			}
		} catch {
			mediaQuery = null;
		}
	}

	listenersBound = true;
	unbindWindowListeners = () => {
		window.removeEventListener("storage", handleStorage);
		if (mediaQuery && typeof mediaQuery.removeEventListener === "function") {
			mediaQuery.removeEventListener("change", handleMediaChange);
		}
		listenersBound = false;
		unbindWindowListeners = null;
	};
	return unbindWindowListeners;
}

export function initTheme(): () => void {
	const stored = readStoredTheme();
	hasExplicitPreference = stored !== null;
	commitTheme(stored ?? getSystemTheme());
	return bindWindowListeners();
}

export function subscribeTheme(listener: ThemeListener): () => void {
	listeners.add(listener);
	if (!listenersBound && typeof window !== "undefined") {
		bindWindowListeners();
	}
	return () => {
		listeners.delete(listener);
	};
}

export function resetThemeStateForTests(): void {
	unbindWindowListeners?.();
	listeners.clear();
	currentTheme = null;
	hasExplicitPreference = false;
}
