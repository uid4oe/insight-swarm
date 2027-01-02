import { pct } from "../../lib/format";

/** Linear confidence bar with gradient fill. */
export function ConfidenceMeter({ value, color }: { value: number; color: string }) {
	const percent = pct(value);
	return (
		// biome-ignore lint/a11y/useSemanticElements: custom gradient bar and percentage label require ARIA meter wrapper
		<div
			role="meter"
			aria-valuenow={percent}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-label={`Confidence ${percent}%`}
			className="flex items-center gap-3"
		>
			<div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-surface-hover">
				{percent > 0 && (
					<div
						className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-700 ease-out"
						style={{
							width: `${percent}%`,
							background: `linear-gradient(90deg, color-mix(in srgb, ${color} 50%, transparent), ${color})`,
							boxShadow: `0 0 12px color-mix(in srgb, ${color} 25%, transparent)`,
						}}
					/>
				)}
			</div>
			<span className="shrink-0 font-mono text-[12px] font-semibold tabular-nums" style={{ color }}>
				{percent}%
			</span>
		</div>
	);
}

/** Radial ring confidence indicator — used in hero headers. */
export function ConfidenceRing({
	value,
	color,
	size = 56,
	strokeWidth = 3.5,
}: {
	value: number;
	color: string;
	size?: number;
	strokeWidth?: number;
}) {
	const clampedRatio = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
	const r = Math.max(1, (size - strokeWidth) / 2 - 2);
	const circ = 2 * Math.PI * r;
	const offset = circ * (1 - clampedRatio);
	const displayPct = pct(value);

	return (
		<div className="relative shrink-0" style={{ width: size, height: size }}>
			<svg
				width={size}
				height={size}
				viewBox={`0 0 ${size} ${size}`}
				role="img"
				className="block -rotate-90 overflow-visible"
				aria-label={`Confidence: ${displayPct}%`}
			>
				<circle
					cx={size / 2}
					cy={size / 2}
					r={r}
					fill="none"
					stroke="currentColor"
					strokeWidth={strokeWidth}
					className="text-surface-hover"
				/>
				{clampedRatio > 0 && (
					<circle
						cx={size / 2}
						cy={size / 2}
						r={r}
						fill="none"
						stroke={color}
						strokeWidth={strokeWidth}
						strokeDasharray={circ}
						strokeDashoffset={offset}
						strokeLinecap="round"
						className="transition-[stroke-dashoffset] duration-700 ease-out"
						style={{ filter: `drop-shadow(0 0 4px color-mix(in srgb, ${color} 40%, transparent))` }}
					/>
				)}
			</svg>
			<span
				aria-hidden="true"
				className="absolute inset-0 flex items-center justify-center font-mono text-[13px] font-bold tabular-nums"
				style={{ color }}
			>
				<span>
					{displayPct}
					<span className="text-[9.5px] font-medium opacity-90">%</span>
				</span>
			</span>
		</div>
	);
}
