import { pct } from "../../lib/format";

export function ConfidenceBar({ value, className = "" }: { value: number; className?: string }) {
	const percent = pct(value);
	const barColor = percent >= 75 ? "bg-success/60" : percent >= 50 ? "bg-warning/50" : "bg-error/65";
	return (
		// biome-ignore lint/a11y/useSemanticElements: custom compact bar and tabular label require ARIA meter wrapper
		<div
			role="meter"
			aria-valuenow={percent}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-label={`Confidence ${percent}%`}
			className={`flex shrink-0 items-center gap-1.5 ${className}`.trim()}
		>
			<div className="h-1 w-20 overflow-hidden rounded-full bg-surface-hover">
				<div className={`h-full rounded-full ${barColor}`} style={{ width: `${percent}%` }} />
			</div>
			<span className="w-8 text-right text-meta tabular-nums">{percent}%</span>
		</div>
	);
}
