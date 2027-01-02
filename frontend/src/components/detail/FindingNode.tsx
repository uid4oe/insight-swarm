import { useTheme } from "../../hooks/useTheme";
import { getAgentColor, getAgentLabel } from "../../lib/agents";
import { resolveFindingUuidMentions } from "../../lib/emergence-analytics";
import { humanizeToken, pct } from "../../lib/format";
import type { AgentMeta, Finding } from "../../lib/types";

interface Props {
	finding: Finding;
	compact?: boolean;
	agentMeta?: AgentMeta[];
	allFindings?: Finding[];
	findingIndexMap?: Map<string, number>;
	onSelect?: (findingId: string) => void;
}

export function FindingNode({ finding, compact, agentMeta = [], allFindings = [], findingIndexMap, onSelect }: Props) {
	const { theme } = useTheme();
	const color = getAgentColor(finding.agent_id, agentMeta, theme);
	const resolvedDescription = finding.description
		? resolveFindingUuidMentions(finding.description, allFindings, findingIndexMap)
		: "";

	if (compact) {
		const inner = (
			<>
				<span className="text-[11px] font-bold uppercase tracking-wide" style={{ color }}>
					{getAgentLabel(finding.agent_id, agentMeta)}
				</span>{" "}
				<span className="text-[12px] text-text-secondary">{finding.title}</span>
			</>
		);

		if (onSelect) {
			return (
				<button
					type="button"
					onClick={() => onSelect(finding.id)}
					className="min-h-[28px] w-full cursor-pointer rounded-md border border-border border-l-2 bg-chip-subtle py-1.5 pl-3 pr-2 text-left transition-colors hover:border-border-light hover:bg-chip pointer-coarse:min-h-10"
					style={{ borderLeftColor: color }}
				>
					{inner}
				</button>
			);
		}

		return (
			<div
				className="rounded-md border border-border border-l-2 bg-chip-subtle py-1 pl-3 pr-2"
				style={{ borderLeftColor: color }}
			>
				{inner}
			</div>
		);
	}

	const content = (
		<>
			<div className="mb-0.5 flex items-center justify-between">
				<span className="text-[11px] font-bold uppercase tracking-wide" style={{ color }}>
					{getAgentLabel(finding.agent_id, agentMeta)}
				</span>
				<span className="font-mono text-[11px] tabular-nums text-text-quaternary">{pct(finding.confidence)}%</span>
			</div>
			<div className="text-[13px] font-medium leading-snug text-text-primary">{finding.title}</div>
			{resolvedDescription && (
				<div className="mt-0.5 text-[12px] leading-relaxed text-text-tertiary line-clamp-3">{resolvedDescription}</div>
			)}
			{(finding.tags.length > 0 || finding.references.length > 0) && (
				<div className="mt-1.5 flex flex-wrap gap-1">
					{finding.references.length > 0 && (
						<span className="rounded-md bg-accent/[0.08] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-accent">
							{finding.references.length} ref{finding.references.length !== 1 ? "s" : ""}
						</span>
					)}
					{finding.tags.slice(0, 5).map((tag) => (
						<span key={tag} className="rounded-md bg-chip px-1.5 py-0.5 text-[10px] text-text-quaternary">
							{humanizeToken(tag)}
						</span>
					))}
				</div>
			)}
		</>
	);

	if (onSelect) {
		return (
			<button
				type="button"
				onClick={() => onSelect(finding.id)}
				className="card-interactive min-h-[40px] w-full cursor-pointer rounded-md border border-border border-l-[3px] bg-chip-subtle px-3.5 py-2.5 text-left hover:bg-chip pointer-coarse:min-h-11"
				style={{ borderLeftColor: color }}
			>
				{content}
			</button>
		);
	}

	return (
		<div
			className="rounded-md border border-border border-l-[3px] bg-chip-subtle px-3.5 py-2.5"
			style={{ borderLeftColor: color }}
		>
			{content}
		</div>
	);
}
