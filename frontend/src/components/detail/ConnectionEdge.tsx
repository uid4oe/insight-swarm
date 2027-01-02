import { useTheme } from "../../hooks/useTheme";
import { getAgentColor, getAgentLabel } from "../../lib/agents";
import { getRelationshipColors, RELATIONSHIP_ICONS, RELATIONSHIP_TEXT_COLORS } from "../../lib/constants";
import { pct } from "../../lib/format";
import type { AgentMeta, Connection } from "../../lib/types";

interface Props {
	connection: Connection;
	agentMeta?: AgentMeta[];
	direction?: "out" | "in";
	targetNumber?: number;
	targetTitle?: string;
	reasoning?: string;
	onClick?: () => void;
}

export function ConnectionEdge({
	connection,
	agentMeta = [],
	direction,
	targetNumber,
	targetTitle,
	reasoning,
	onClick,
}: Props) {
	const { theme } = useTheme();
	const relColor = getRelationshipColors(theme)[connection.relationship] ?? "var(--color-text-tertiary)";
	const agentColor = getAgentColor(connection.created_by, agentMeta, theme);
	const arrow = direction === "out" ? "\u2192" : direction === "in" ? "\u2190" : null;

	const titleParts: string[] = [];
	if (targetTitle) {
		titleParts.push(targetNumber !== undefined ? `#${targetNumber} ${targetTitle}` : targetTitle);
	}
	if (reasoning) {
		titleParts.push(reasoning);
	}
	const tooltip = titleParts.length > 0 ? titleParts.join(" — ") : undefined;

	const pillStyle = {
		background: `color-mix(in srgb, ${relColor} 8%, transparent)`,
		border: `1px solid color-mix(in srgb, ${relColor} 15%, transparent)`,
	};

	const baseClass = `inline-flex min-h-[28px] items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-semibold pointer-coarse:min-h-10 ${RELATIONSHIP_TEXT_COLORS[connection.relationship] ?? "text-text-quaternary"}`;

	const inner = (
		<>
			<span aria-hidden="true">{RELATIONSHIP_ICONS[connection.relationship] ?? "~"}</span>
			<span>{connection.relationship}</span>
			{arrow && <span aria-hidden="true">{arrow}</span>}
			{targetNumber !== undefined && (
				<span className="font-mono font-semibold tabular-nums text-text-secondary">#{targetNumber}</span>
			)}
			<span className="font-mono tabular-nums">({pct(connection.strength)}%)</span>
			<span className="font-bold uppercase tracking-wide" style={{ color: agentColor }}>
				{getAgentLabel(connection.created_by, agentMeta)}
			</span>
		</>
	);

	if (onClick) {
		return (
			<button
				type="button"
				onClick={onClick}
				title={tooltip}
				className={`${baseClass} cursor-pointer transition-opacity hover:opacity-85`}
				style={pillStyle}
			>
				{inner}
			</button>
		);
	}

	return (
		<span title={tooltip} className={baseClass} style={pillStyle}>
			{inner}
		</span>
	);
}
