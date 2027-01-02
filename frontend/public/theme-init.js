(() => {
	const STORAGE_KEY = "insight-swarm-theme";
	const THEME_COLORS = { dark: "#070709", light: "#faf9f7" };
	let theme = null;
	try {
		const stored = window.localStorage.getItem(STORAGE_KEY);
		if (stored === "light" || stored === "dark") {
			theme = stored;
		}
	} catch {
		// Ignore SecurityError or unavailable storage.
	}
	if (!theme) {
		try {
			theme =
				typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: light)").matches
					? "light"
					: "dark";
		} catch {
			theme = "dark";
		}
	}
	const root = document.documentElement;
	root.setAttribute("data-theme", theme);
	root.classList.toggle("dark", theme === "dark");
	root.style.colorScheme = theme;
	const meta = document.querySelector('meta[name="theme-color"]');
	if (meta) {
		meta.setAttribute("content", THEME_COLORS[theme]);
	}
})();
