import { memo } from "react";
import { useTheme } from "../../hooks/useTheme";
import { MoonIcon, SunIcon } from "./Icons";

interface Props {
	className?: string;
}

export const ThemeToggle = memo(function ThemeToggle({ className = "" }: Props) {
	const { isDark, toggleTheme } = useTheme();
	const nextLabel = isDark ? "Switch to light mode" : "Switch to dark mode";

	return (
		<button
			type="button"
			onClick={toggleTheme}
			aria-label={nextLabel}
			title={nextLabel}
			className={`inline-flex h-8 w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-surface/80 text-text-secondary shadow-[var(--panel-rim)] motion-safe:transition-[background-color,border-color,color,scale,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border-light hover:bg-surface hover:text-text-primary motion-safe:active:scale-95 ${className}`.trim()}
		>
			{isDark ? <SunIcon /> : <MoonIcon />}
		</button>
	);
});
