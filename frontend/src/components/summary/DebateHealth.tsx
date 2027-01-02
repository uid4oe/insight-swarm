import { useMemo } from "react";
import type { ChallengeStatus, ContradictionBand } from "../../lib/emergence-analytics";
import { pct } from "../../lib/format";
import type { StructuredSummary } from "../../lib/types";

const CHALLENGE_STATUS_META: Record<ChallengeStatus, { label: string; pill: string }> = {
	strong_dissent: { label: "Strong dissent", pill: "pill-success" },
	meets_rule: { label: "Meets 30% rule", pill: "pill-success" },
	below_rule: { label: "Below 30% rule", pill: "pill-warning" },
	no_votes: { label: "Low contention", pill: "pill-warning" },
};

const CONTRADICTION_BAND_META: Record<ContradictionBand, { label: string; color: string }> = {
	deficit: { label: "Below 15% target", color: "text-warning" },
	balanced: { label: "Balanced (15–50%)", color: "text-success" },
	high: { label: "Above 50% band", color: "text-warning" },
};

export function DebateHealth({
	score,
	confidenceDist,
	keyDebates,
	challengeStatus = "no_votes",
	contradictionRatio,
	contradictionBand,
}: {
	score: StructuredSummary["disagreementScore"];
	confidenceDist: StructuredSummary["confidenceDistribution"];
	keyDebates?: StructuredSummary["keyDebates"];
	challengeStatus?: ChallengeStatus;
	contradictionRatio?: number;
	contradictionBand?: ContradictionBand;
}) {
	const challengePct = pct(score.challengeVoteRatio);
	const agreementPct = pct(confidenceDist.agentAgreement);

	const challengeMeta = CHALLENGE_STATUS_META[challengeStatus];
	const contradictionDisplay =
		contradictionRatio !== undefined && contradictionBand !== undefined
			? { percent: pct(contradictionRatio), ...CONTRADICTION_BAND_META[contradictionBand] }
			: null;

	const resolutionCounts = useMemo(() => {
		if (!keyDebates?.length) return null;
		let resolved = 0;
		let partial = 0;
		let unresolved = 0;
		for (const d of keyDebates) {
			const res: string = d.resolution;
			if (res === "resolved") resolved++;
			else if (res === "unresolved" || res === "contested") unresolved++;
			else partial++;
		}
		return { resolved, partial, unresolved };
	}, [keyDebates]);

	return (
		<div className="@container space-y-2 px-1">
			<div className="flex items-center justify-between gap-2">
				<span className="text-[13px] font-medium text-text-secondary">Debate quality</span>
				<span className={`pill text-[10.5px] font-semibold ${challengeMeta.pill}`}>{challengeMeta.label}</span>
			</div>
			<div className="grid grid-cols-2 gap-2 @[290px]:grid-cols-3">
				<div className="col-span-2 rounded-md bg-surface/60 px-2.5 py-2 text-center @[290px]:col-span-1">
					<div className="font-mono text-[18px] font-semibold leading-tight tabular-nums text-text-primary">
						{challengePct}%
					</div>
					<div className="mt-0.5 text-meta">Challenge rate</div>
				</div>
				<div className="rounded-md bg-surface/60 px-2.5 py-2 text-center">
					<div className="font-mono text-[18px] font-semibold leading-tight tabular-nums text-text-primary">
						{score.tensionCount}
					</div>
					<div className="mt-0.5 text-meta">Tensions</div>
				</div>
				<div className="rounded-md bg-surface/60 px-2.5 py-2 text-center">
					<div className="font-mono text-[18px] font-semibold leading-tight tabular-nums text-text-primary">
						{score.unresolvedTensions}
					</div>
					<div className="mt-0.5 text-meta">Unresolved</div>
				</div>
			</div>
			{contradictionDisplay && (
				<div className="flex items-center justify-between text-meta">
					<span>Contradiction balance</span>
					<span className={`font-medium tabular-nums ${contradictionDisplay.color}`}>
						{contradictionDisplay.percent}% · {contradictionDisplay.label}
					</span>
				</div>
			)}
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
				<span>Confidence:</span>
				<span className="text-success tabular-nums">{confidenceDist.high} high</span>
				<span className="text-warning tabular-nums">{confidenceDist.medium} med</span>
				<span className="text-error tabular-nums">{confidenceDist.low} low</span>
				<span className="text-text-quaternary">·</span>
				<span className="tabular-nums">{agreementPct}% agreement</span>
			</div>
			{resolutionCounts && (
				<div className="flex items-center gap-2 border-t border-border/30 pt-1 text-meta">
					<span className="text-text-quaternary">Debates:</span>
					{resolutionCounts.resolved > 0 && (
						<span className="text-success tabular-nums">{resolutionCounts.resolved} resolved</span>
					)}
					{resolutionCounts.partial > 0 && (
						<span className="text-warning tabular-nums">{resolutionCounts.partial} partial</span>
					)}
					{resolutionCounts.unresolved > 0 && (
						<span className="text-error tabular-nums">{resolutionCounts.unresolved} unresolved</span>
					)}
				</div>
			)}
		</div>
	);
}
