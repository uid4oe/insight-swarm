import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { isAbortError } from "../../lib/api";
import { loadThesisDetail, ThesisNotYetRevealedError } from "../../lib/data-source";
import { buildFindingIndexMap, resolveFindingUuidMentions } from "../../lib/emergence-analytics";
import { getDisplayThesisStatus, humanizeToken } from "../../lib/format";
import { buildRouteURL } from "../../lib/router";
import { useAppStore } from "../../lib/store";
import type { ThesisDetail as ThesisDetailType } from "../../lib/types";
import { ConfidenceRing } from "../common/ConfidenceMeter";
import { Drawer } from "../common/Drawer";
import { CheckIcon, CopyIcon } from "../common/Icons";
import { DrawerBackButton } from "./DrawerBackButton";
import { EmergenceNarrative } from "./EmergenceNarrative";
import { EvidenceChain } from "./EvidenceChain";
import { VotesSection } from "./VotesSection";

interface Props {
	taskId: string;
	thesisId: string;
	onClose: () => void;
	onOpenFinding?: (findingId: string) => void;
	onFocusOnGraph?: (thesisId: string) => void;
	canGoBack?: boolean;
	backLabel?: string;
	onGoBack?: () => void;
}

const STATUS_STYLE: Record<string, string> = {
	proposed: "pill-info",
	validated: "pill-success",
	refined: "pill-warning",
	contested: "pill-error",
};

export function ThesisDetailView({
	taskId,
	thesisId,
	onClose,
	onOpenFinding,
	onFocusOnGraph,
	canGoBack,
	backLabel,
	onGoBack,
}: Props) {
	const agentMeta = useAppStore((s) => s.agentMeta);
	const activeGraphState = useAppStore((s) => s.activeGraphState);
	const archivedState = useAppStore((s) => s.archivedState);
	const replayMode = useAppStore((s) => s.replayMode);
	const [data, setData] = useState<ThesisDetailType | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notYetRevealed, setNotYetRevealed] = useState(false);
	const [retryCount, setRetryCount] = useState(0);
	const prevKeyRef = useRef<string>("");
	const thesisKey = `${taskId}:${thesisId}`;
	const { copied, triggerCopy } = useCopyFeedback(thesisKey);
	const graphSource = replayMode ? activeGraphState : (activeGraphState ?? archivedState);

	// biome-ignore lint/correctness/useExhaustiveDependencies: retryCount intentionally retriggers load on manual retry
	useEffect(() => {
		let cancelled = false;
		if (prevKeyRef.current !== thesisKey) {
			prevKeyRef.current = thesisKey;
			setData(null);
		}
		setError(null);
		setNotYetRevealed(false);
		const controller = new AbortController();

		loadThesisDetail(taskId, thesisId, graphSource, controller.signal, { allowSnapshotFallback: !replayMode })
			.then((result) => {
				if (!cancelled) {
					setData(result);
					setNotYetRevealed(false);
				}
			})
			.catch((e) => {
				if (cancelled) return;
				if (isAbortError(e, controller.signal)) return;
				setData(null);
				if (e instanceof ThesisNotYetRevealedError) {
					setNotYetRevealed(true);
					return;
				}
				setError(e instanceof Error ? e.message : "Failed to load thesis details");
			});
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [taskId, thesisId, thesisKey, graphSource, replayMode, retryCount]);

	const allFindings = useMemo(
		() => (graphSource?.findings.length ? graphSource.findings : (data?.evidenceFindings ?? [])),
		[graphSource, data],
	);
	const findingIndexMap = useMemo(() => buildFindingIndexMap(allFindings), [allFindings]);

	// Keep canonical graphSource.findings ordering first so #N indices stay aligned across all views
	const voteLookupFindings = useMemo(() => {
		if (!data) return [];
		if (!graphSource?.findings.length) return data.evidenceFindings;
		const seen = new Set(graphSource.findings.map((f) => f.id));
		const extras = data.evidenceFindings.filter((f) => !seen.has(f.id));
		return extras.length > 0 ? [...graphSource.findings, ...extras] : graphSource.findings;
	}, [data, graphSource]);

	const handleCopyLink = useCallback(() => {
		const path = buildRouteURL({ taskId, thesis: thesisId });
		const url = typeof window !== "undefined" ? `${window.location.origin}${path}` : path;
		void triggerCopy(url, "Link copied to clipboard", "Could not copy link");
	}, [taskId, thesisId, triggerCopy]);

	const headerStart = canGoBack && onGoBack ? <DrawerBackButton label={backLabel} onClick={onGoBack} /> : undefined;

	const thesisColor = "var(--color-thesis)";
	const displayStatus = data ? getDisplayThesisStatus(data.thesis) : null;

	const hero = data ? (
		<div className="relative px-6 pb-5 pt-2">
			<div className="mb-3 flex flex-wrap items-center gap-2">
				<span className={`pill text-[11px] font-semibold ${displayStatus ? (STATUS_STYLE[displayStatus] ?? "") : ""}`}>
					{displayStatus}
				</span>
				{data.emergence_score >= 2 && (
					<span
						className={`pill text-[11px] font-semibold ${data.emergence_score >= 3 ? "emergence-badge-high" : "emergence-badge-low"}`}
					>
						{data.emergence_score}-agent convergence
					</span>
				)}
				{data.thesis.market_size && (
					<span className="rounded-md bg-white/[0.04] px-2 py-0.5 text-[11px] text-text-quaternary">
						{humanizeToken(data.thesis.market_size, { capitalize: true })}
					</span>
				)}
				{data.thesis.timing && (
					<span className="rounded-md bg-white/[0.04] px-2 py-0.5 text-[11px] text-text-quaternary">
						{humanizeToken(data.thesis.timing, { capitalize: true })}
					</span>
				)}
			</div>

			<div className="flex items-start gap-4">
				<div className="min-w-0 flex-1">
					<h2 className="text-[17px] font-semibold leading-snug text-text-primary">{data.thesis.title}</h2>
					<div className="mt-3 flex flex-wrap items-center gap-1.5">
						{onFocusOnGraph && (
							<button
								type="button"
								onClick={() => onFocusOnGraph(thesisId)}
								className="inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface/70 px-2.5 py-1 text-[11.5px] font-medium text-text-secondary transition-colors hover:border-accent/40 hover:bg-surface hover:text-text-primary pointer-coarse:min-h-11"
							>
								<svg
									aria-hidden="true"
									width="12"
									height="12"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
								>
									<circle cx="12" cy="12" r="3" />
									<path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
								</svg>
								Focus on Graph
							</button>
						)}
						<button
							type="button"
							onClick={handleCopyLink}
							className="inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface/70 px-2.5 py-1 text-[11.5px] font-medium text-text-secondary transition-colors hover:border-border-light hover:bg-surface hover:text-text-primary pointer-coarse:min-h-11"
						>
							{copied ? <CheckIcon className="h-3 w-3 text-success" /> : <CopyIcon className="h-3 w-3" />}
							<span>{copied ? "Copied" : "Copy Link"}</span>
						</button>
					</div>
				</div>
				<ConfidenceRing value={data.thesis.confidence} color={thesisColor} />
			</div>
		</div>
	) : null;

	return (
		<Drawer
			onClose={onClose}
			onEscape={canGoBack && onGoBack ? onGoBack : undefined}
			headerStart={headerStart}
			scrollKey={thesisKey}
			hero={hero ?? undefined}
			accent={thesisColor}
			label={data?.thesis.title ?? "Thesis details"}
		>
			{notYetRevealed && (
				<div className="flex flex-col items-center gap-2.5 px-4 py-16 text-center">
					<div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-border/60 bg-surface/60 text-text-quaternary">
						<span aria-hidden="true" className="text-base">
							★
						</span>
					</div>
					<p className="text-[13.5px] font-medium text-text-primary">Not yet revealed at current replay step</p>
					<p className="max-w-xs text-[12.5px] leading-relaxed text-text-quaternary">
						Step forward or scrub later in the timeline to inspect this thesis.
					</p>
				</div>
			)}

			{error && !notYetRevealed && (
				<div role="alert" className="flex flex-col items-center gap-3 py-12 text-center">
					<div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-error/[0.08]">
						<span aria-hidden="true" className="text-lg text-error">
							!
						</span>
					</div>
					<p className="text-[13px] text-error">{error}</p>
					<button
						type="button"
						onClick={() => setRetryCount((n) => n + 1)}
						className="btn-ghost min-h-[30px] px-4 py-1.5 text-[12.5px] pointer-coarse:min-h-11"
					>
						Retry
					</button>
				</div>
			)}

			{!data && !error && !notYetRevealed && (
				<div role="status" className="flex flex-col items-center gap-3 py-20">
					<span aria-hidden="true" className="spinner-lg" />
					<span className="text-[12px] text-text-quaternary">Loading thesis details...</span>
				</div>
			)}

			{data && (
				<div className="flex flex-col gap-5">
					<div>
						<p className="text-[13.5px] leading-[1.75] text-text-secondary">
							{resolveFindingUuidMentions(data.thesis.thesis, allFindings, findingIndexMap)}
						</p>
					</div>

					{data.emergence_score >= 2 && (
						<EmergenceNarrative
							findings={data.evidenceFindings}
							allFindings={allFindings}
							findingIndexMap={findingIndexMap}
							connections={data.allRelevantConnections}
							evidenceItems={data.thesis.evidence}
							agentMeta={agentMeta}
							onOpenFinding={onOpenFinding}
						/>
					)}

					{data.evidenceFindings.length > 0 && (
						<div>
							<div className="mb-2 flex items-center gap-2">
								<h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">Evidence</h3>
								<span className="font-mono text-[11px] tabular-nums text-text-quaternary">
									{data.evidenceFindings.length}
								</span>
								<span aria-hidden="true" className="flex-1 border-b border-border/20" />
							</div>
							<EvidenceChain
								findings={data.evidenceFindings}
								allFindings={allFindings}
								findingIndexMap={findingIndexMap}
								connections={data.allRelevantConnections}
								reactionChains={data.reactionChains}
								evidenceItems={data.thesis.evidence}
								agentMeta={agentMeta}
								onOpenFinding={onOpenFinding}
							/>
						</div>
					)}

					{data.thesis.votes.length > 0 && (
						<div>
							<div className="mb-2 flex items-center gap-2">
								<h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">Votes</h3>
								<span className="font-mono text-[11px] tabular-nums text-text-quaternary">
									{data.thesis.votes.length}
								</span>
								<span aria-hidden="true" className="flex-1 border-b border-border/20" />
							</div>
							<VotesSection
								votes={data.thesis.votes}
								evidenceFindings={voteLookupFindings}
								findingIndexMap={findingIndexMap}
								agentMeta={agentMeta}
								onOpenFinding={onOpenFinding}
							/>
						</div>
					)}

					{data.thesis.risks.length > 0 && (
						<div>
							<div className="mb-2 flex items-center gap-2">
								<h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">Risks</h3>
								<span aria-hidden="true" className="flex-1 border-b border-border/20" />
							</div>
							<ul className="list-none space-y-2 p-0">
								{data.thesis.risks.map((r) => (
									<li key={r} className="flex items-start gap-2.5 text-[13px] leading-[1.65] text-text-secondary">
										<span
											aria-hidden="true"
											className="mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-error/[0.08] text-[9px] font-bold text-error"
										>
											!
										</span>
										{resolveFindingUuidMentions(r, allFindings, findingIndexMap)}
									</li>
								))}
							</ul>
						</div>
					)}
				</div>
			)}
		</Drawer>
	);
}
