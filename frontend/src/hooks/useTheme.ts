import { useSyncExternalStore } from "react";
import { getActiveTheme, setTheme, subscribeTheme, type Theme, toggleTheme } from "../lib/theme";

const getServerTheme = (): Theme => "dark";

export function useTheme() {
	const theme = useSyncExternalStore(subscribeTheme, getActiveTheme, getServerTheme);
	return {
		theme,
		isDark: theme === "dark",
		isLight: theme === "light",
		setTheme,
		toggleTheme,
	};
}
