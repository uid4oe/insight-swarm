import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applyThemeToDocument,
	getActiveTheme,
	getSystemTheme,
	initTheme,
	parseTheme,
	readStoredTheme,
	resetThemeStateForTests,
	resolveInitialTheme,
	setTheme,
	subscribeTheme,
	THEME_COLORS,
	THEME_STORAGE_KEY,
	toggleTheme,
	writeStoredTheme,
} from "./theme";

interface MockEnvOptions {
	stored?: string | null;
	storageThrows?: boolean;
	systemLight?: boolean;
}

function installMockBrowser(options: MockEnvOptions = {}) {
	const store = new Map<string, string>();
	if (options.stored != null) {
		store.set(THEME_STORAGE_KEY, options.stored);
	}

	const attrs = new Map<string, string>();
	const classes = new Set<string>();
	const style: { colorScheme: string } = { colorScheme: "" };
	const metaAttrs = new Map<string, string>([["content", THEME_COLORS.dark]]);
	const metaEl = {
		getAttribute: (name: string) => metaAttrs.get(name) ?? null,
		setAttribute: (name: string, value: string) => {
			metaAttrs.set(name, value);
		},
	};

	const mockDocument = {
		documentElement: {
			getAttribute: (name: string) => attrs.get(name) ?? null,
			setAttribute: (name: string, value: string) => {
				attrs.set(name, value);
			},
			classList: {
				toggle: (cls: string, force?: boolean) => {
					const shouldHave = force !== undefined ? force : !classes.has(cls);
					if (shouldHave) classes.add(cls);
					else classes.delete(cls);
					return shouldHave;
				},
				contains: (cls: string) => classes.has(cls),
			},
			style,
		},
		querySelector: (selector: string) => (selector === 'meta[name="theme-color"]' ? metaEl : null),
	};

	const storageListeners = new Set<(event: StorageEvent) => void>();
	const mediaListeners = new Set<(event: MediaQueryListEvent) => void>();
	let systemIsLight = options.systemLight ?? false;

	const mockStorage: Storage = {
		get length() {
			return store.size;
		},
		clear: () => store.clear(),
		key: (index: number) => [...store.keys()][index] ?? null,
		getItem: (key: string) => {
			if (options.storageThrows) {
				throw new DOMException("Storage access denied", "SecurityError");
			}
			return store.get(key) ?? null;
		},
		setItem: (key: string, value: string) => {
			if (options.storageThrows) {
				throw new DOMException("Storage access denied", "SecurityError");
			}
			store.set(key, value);
		},
		removeItem: (key: string) => {
			if (options.storageThrows) {
				throw new DOMException("Storage access denied", "SecurityError");
			}
			store.delete(key);
		},
	};

	const mockSessionStorage: Storage = {
		length: 0,
		clear: () => {},
		key: () => null,
		getItem: () => null,
		setItem: () => {},
		removeItem: () => {},
	};

	const mockWindow: Record<string, unknown> = {
		sessionStorage: mockSessionStorage,
		matchMedia: (query: string) => {
			const matches =
				query === "(prefers-color-scheme: light)"
					? systemIsLight
					: query === "(prefers-color-scheme: dark)"
						? !systemIsLight
						: false;
			return {
				media: query,
				matches,
				addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
					mediaListeners.add(cb);
				},
				removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
					mediaListeners.delete(cb);
				},
			};
		},
		addEventListener: (type: string, cb: (event: StorageEvent) => void) => {
			if (type === "storage") storageListeners.add(cb);
		},
		removeEventListener: (type: string, cb: (event: StorageEvent) => void) => {
			if (type === "storage") storageListeners.delete(cb);
		},
	};

	if (options.storageThrows) {
		Object.defineProperty(mockWindow, "localStorage", {
			configurable: true,
			get() {
				throw new DOMException("Storage access denied", "SecurityError");
			},
		});
	} else {
		mockWindow.localStorage = mockStorage;
	}

	vi.stubGlobal("window", mockWindow);
	vi.stubGlobal("document", mockDocument);

	return {
		store,
		attrs,
		classes,
		style,
		metaAttrs,
		mockWindow,
		mockDocument,
		mockStorage,
		mockSessionStorage,
		dispatchStorage: (key: string | null, newValue: string | null, storageArea: Storage | null = mockStorage) => {
			if (storageArea === mockStorage) {
				if (key !== null) {
					if (newValue === null) store.delete(key);
					else store.set(key, newValue);
				} else {
					store.clear();
				}
			}
			for (const cb of storageListeners) {
				cb({ key, newValue, storageArea } as StorageEvent);
			}
		},
		setSystemLight: (nextLight: boolean) => {
			systemIsLight = nextLight;
			for (const cb of mediaListeners) {
				cb({ matches: nextLight } as MediaQueryListEvent);
			}
		},
	};
}

afterEach(() => {
	resetThemeStateForTests();
	vi.unstubAllGlobals();
});

describe("theme helpers and lifecycle", () => {
	it("parses only valid light/dark values", () => {
		expect(parseTheme("light")).toBe("light");
		expect(parseTheme("dark")).toBe("dark");
		expect(parseTheme("system")).toBeNull();
		expect(parseTheme("")).toBeNull();
		expect(parseTheme(null)).toBeNull();
		expect(parseTheme(undefined)).toBeNull();
	});

	it("initializes from localStorage when valid and applies data-theme, .dark, color-scheme, and theme-color", () => {
		const env = installMockBrowser({ stored: "light", systemLight: false });
		const cleanup = initTheme();

		expect(getActiveTheme()).toBe("light");
		expect(env.attrs.get("data-theme")).toBe("light");
		expect(env.classes.has("dark")).toBe(false);
		expect(env.style.colorScheme).toBe("light");
		expect(env.metaAttrs.get("content")).toBe(THEME_COLORS.light);

		cleanup();
	});

	it("falls back to prefers-color-scheme when localStorage is empty or invalid", () => {
		const lightEnv = installMockBrowser({ stored: "invalid-value", systemLight: true });
		expect(resolveInitialTheme()).toBe("light");
		const cleanupLight = initTheme();
		expect(getActiveTheme()).toBe("light");
		expect(lightEnv.attrs.get("data-theme")).toBe("light");
		expect(lightEnv.classes.has("dark")).toBe(false);
		cleanupLight();

		resetThemeStateForTests();

		const darkEnv = installMockBrowser({ stored: null, systemLight: false });
		expect(resolveInitialTheme()).toBe("dark");
		const cleanupDark = initTheme();
		expect(getActiveTheme()).toBe("dark");
		expect(darkEnv.attrs.get("data-theme")).toBe("dark");
		expect(darkEnv.classes.has("dark")).toBe(true);
		expect(darkEnv.metaAttrs.get("content")).toBe(THEME_COLORS.dark);
		cleanupDark();
	});

	it("defaults safely to dark when matchMedia is unavailable", () => {
		expect(getSystemTheme(undefined)).toBe("dark");
		expect(getSystemTheme({ matchMedia: undefined as unknown as Window["matchMedia"] })).toBe("dark");
	});

	it("handles SecurityError from blocked localStorage without throwing and still toggles runtime theme", () => {
		const env = installMockBrowser({ storageThrows: true, systemLight: true });

		expect(readStoredTheme()).toBeNull();
		expect(writeStoredTheme("dark")).toBe(false);

		const cleanup = initTheme();
		expect(getActiveTheme()).toBe("light");
		expect(env.attrs.get("data-theme")).toBe("light");

		const toggled = toggleTheme();
		expect(toggled).toBe("dark");
		expect(getActiveTheme()).toBe("dark");
		expect(env.attrs.get("data-theme")).toBe("dark");
		expect(env.classes.has("dark")).toBe(true);
		expect(env.style.colorScheme).toBe("dark");
		expect(env.metaAttrs.get("content")).toBe(THEME_COLORS.dark);

		// Explicit toggle stays pinned across OS scheme changes even when storage is blocked
		env.setSystemLight(false);
		env.setSystemLight(true);
		expect(getActiveTheme()).toBe("dark");

		// Storage events (including sessionStorage / clear) are ignored safely when localStorage getter throws
		expect(() => env.dispatchStorage(THEME_STORAGE_KEY, "light", env.mockSessionStorage)).not.toThrow();
		expect(() => env.dispatchStorage(null, null, env.mockSessionStorage)).not.toThrow();
		expect(getActiveTheme()).toBe("dark");

		cleanup();
	});

	it("persists theme on toggle and setTheme and notifies subscribers", () => {
		const env = installMockBrowser({ stored: null, systemLight: false });
		const cleanup = initTheme();
		const listener = vi.fn();
		const unsub = subscribeTheme(listener);

		expect(getActiveTheme()).toBe("dark");

		expect(toggleTheme()).toBe("light");
		expect(env.store.get(THEME_STORAGE_KEY)).toBe("light");
		expect(env.attrs.get("data-theme")).toBe("light");
		expect(env.classes.has("dark")).toBe(false);
		expect(listener).toHaveBeenCalledTimes(1);

		// Setting same theme is a no-op for notifications
		setTheme("light");
		expect(listener).toHaveBeenCalledTimes(1);

		expect(toggleTheme()).toBe("dark");
		expect(env.store.get(THEME_STORAGE_KEY)).toBe("dark");
		expect(env.attrs.get("data-theme")).toBe("dark");
		expect(env.classes.has("dark")).toBe(true);
		expect(listener).toHaveBeenCalledTimes(2);

		unsub();
		cleanup();
	});

	it("syncs theme across tabs via storage events and follows OS changes only when no explicit preference exists", () => {
		const env = installMockBrowser({ stored: null, systemLight: false });
		const cleanup = initTheme();
		const listener = vi.fn();
		const unsub = subscribeTheme(listener);

		expect(getActiveTheme()).toBe("dark");

		// No explicit stored preference -> OS change updates theme
		env.setSystemLight(true);
		expect(getActiveTheme()).toBe("light");
		expect(env.attrs.get("data-theme")).toBe("light");
		expect(listener).toHaveBeenCalledTimes(1);

		// Another tab writes an explicit dark preference
		env.dispatchStorage(THEME_STORAGE_KEY, "dark");
		expect(getActiveTheme()).toBe("dark");
		expect(env.classes.has("dark")).toBe(true);
		expect(listener).toHaveBeenCalledTimes(2);

		// Unrelated storage key is ignored
		env.dispatchStorage("other-key", "light");
		expect(getActiveTheme()).toBe("dark");
		expect(listener).toHaveBeenCalledTimes(2);

		// sessionStorage events (key match and full clear) are ignored via storageArea guard
		env.dispatchStorage(THEME_STORAGE_KEY, "light", env.mockSessionStorage);
		env.dispatchStorage(null, null, env.mockSessionStorage);
		expect(getActiveTheme()).toBe("dark");
		expect(listener).toHaveBeenCalledTimes(2);

		// Explicit preference blocks OS change override
		env.setSystemLight(false);
		env.setSystemLight(true);
		expect(getActiveTheme()).toBe("dark");
		expect(listener).toHaveBeenCalledTimes(2);

		// Another tab clears localStorage -> clears explicit preference and falls back to OS preference (light)
		env.dispatchStorage(null, null);
		expect(getActiveTheme()).toBe("light");
		expect(env.classes.has("dark")).toBe(false);
		expect(listener).toHaveBeenCalledTimes(3);

		// OS changes resume following system preference after localStorage clear
		env.setSystemLight(false);
		expect(getActiveTheme()).toBe("dark");
		expect(listener).toHaveBeenCalledTimes(4);

		// After cleanup(), both storage and matchMedia events remain completely silent
		cleanup();
		env.dispatchStorage(THEME_STORAGE_KEY, "light");
		env.setSystemLight(true);
		expect(getActiveTheme()).toBe("dark");
		expect(listener).toHaveBeenCalledTimes(4);

		unsub();
	});

	it("applyThemeToDocument is a no-op when document is absent", () => {
		expect(() => applyThemeToDocument("light", undefined)).not.toThrow();
	});
});

describe("public/theme-init.js external bootstrap script", () => {
	const scriptSource = readFileSync(resolve(process.cwd(), "frontend/public/theme-init.js"), "utf8");

	it("applies stored light preference synchronously before render", () => {
		const env = installMockBrowser({ stored: "light", systemLight: false });
		runInNewContext(scriptSource, { window: env.mockWindow, document: env.mockDocument });

		expect(env.attrs.get("data-theme")).toBe("light");
		expect(env.classes.has("dark")).toBe(false);
		expect(env.style.colorScheme).toBe("light");
		expect(env.metaAttrs.get("content")).toBe(THEME_COLORS.light);
	});

	it("falls back to prefers-color-scheme when localStorage throws SecurityError", () => {
		const env = installMockBrowser({ storageThrows: true, systemLight: true });
		runInNewContext(scriptSource, { window: env.mockWindow, document: env.mockDocument });

		expect(env.attrs.get("data-theme")).toBe("light");
		expect(env.classes.has("dark")).toBe(false);
		expect(env.style.colorScheme).toBe("light");
		expect(env.metaAttrs.get("content")).toBe(THEME_COLORS.light);
	});

	it("defaults to dark mode when storage is empty and system does not prefer light", () => {
		const env = installMockBrowser({ stored: null, systemLight: false });
		runInNewContext(scriptSource, { window: env.mockWindow, document: env.mockDocument });

		expect(env.attrs.get("data-theme")).toBe("dark");
		expect(env.classes.has("dark")).toBe(true);
		expect(env.style.colorScheme).toBe("dark");
		expect(env.metaAttrs.get("content")).toBe(THEME_COLORS.dark);
	});
});
