import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useRovingTabIndex } from "../../hooks/useRovingTabIndex";
import { useTheme } from "../../hooks/useTheme";
import type { AgentMap } from "../../lib/agents";
import { getAgentColor, getAgentLabel, getAgentShortLabel } from "../../lib/agents";
import { getRelationshipColors } from "../../lib/constants";
import { hasOpenModalOrMenu, isComposingEvent, isTypingTarget } from "../../lib/dom";
import { resolveFindingUuidMentions } from "../../lib/emergence-analytics";
import { pct } from "../../lib/format";
import { useAppStore } from "../../lib/store";
import type { Theme } from "../../lib/theme";
import type {
	AgentId,
	AgentMeta,
	Connection,
	ConnectionRelationship,
	Finding,
	InvestmentThesis,
} from "../../lib/types";
import { CloseIcon, EyeIcon, EyeOffIcon } from "../common/Icons";
import type { PositionMap } from "./graphBuilder";
import { type ConnectionStats, type RoundFilterMode, resolveEffectiveRound } from "./graphFilters";
import { getGraphThemePalette } from "./graphTheme";
import { useGraphData } from "./useGraphData";
import type { EdgeTooltipData, TooltipData } from "./useSigmaInstance";
import { useSigmaInstance } from "./useSigmaInstance";

export interface GraphFilterSnapshot {
	connectedOnly: boolean;
	selectedRound: number | null;
	roundMode: RoundFilterMode;
	activeRelationships: ConnectionRelationship[];
	searchQuery: string;
}

interface Props {
	findings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	agentMeta: AgentMeta[];
	hiddenAgents?: Set<string>;
	onOpenThesis: (thesisId: string) => void;
	onOpenFinding: (findingId: string) => void;
	onOpenAgent?: (agentId: AgentId) => void;
	onToggleAgent?: (agentId: AgentId) => void;
	onResetHiddenAgents?: () => void;
	highlightedThesisId?: string | null;
	selectedGraphThesisId?: string | null;
	pinnedPositions?: PositionMap;
	initialFilters?: Partial<GraphFilterSnapshot>;
	onFiltersChange?: (filters: GraphFilterSnapshot) => void;
	focusedNodeId?: string | null;
	onClearFocusNode?: () => void;
	viewKey?: string;
}

const TOOLTIP_WIDTH = 320;
const TOOLTIP_EST_HEIGHT = 210;
const EDGE_TOOLTIP_WIDTH = 340;
const EDGE_TOOLTIP_EST_HEIGHT = 196;
const TOOLTIP_MARGIN = 14;

const EMPTY_HIDDEN: Set<string> = new Set();

const REL_KEYS: ReadonlyArray<{ key: ConnectionRelationship; label: string }> = [
	{ key: "supports", label: "Supports" },
	{ key: "contradicts", label: "Contradicts" },
	{ key: "enables", label: "Enables" },
	{ key: "amplifies", label: "Amplifies" },
];

const VALID_RELATIONSHIPS = new Set<ConnectionRelationship>(REL_KEYS.map((r) => r.key));

const REL_LABELS: Record<ConnectionRelationship, string> = {
	supports: "Supports",
	contradicts: "Contradicts",
	enables: "Enables",
	amplifies: "Amplifies",
};

function getRelationshipLegend(theme: Theme): Array<{ key: ConnectionRelationship; label: string; color: string }> {
	const colors = getRelationshipColors(theme);
	return REL_KEYS.map((r) => ({ ...r, color: colors[r.key] }));
}

function normalizeRelationships(relationships?: ReadonlyArray<ConnectionRelationship>): ConnectionRelationship[] {
	if (!relationships || relationships.length === 0) return [];
	const seen = new Set<ConnectionRelationship>();
	for (const rel of relationships) {
		if (VALID_RELATIONSHIPS.has(rel)) seen.add(rel);
	}
	return REL_KEYS.map((r) => r.key).filter((key) => seen.has(key));
}

const TOOLTIP_INSET = 12;

function clampTooltipPosition(x: number, y: number, width: number, height: number, offsetX = TOOLTIP_MARGIN) {
	const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
	const winH = typeof window !== "undefined" ? window.innerHeight : 800;
	let left = x + offsetX;
	let top = y - TOOLTIP_INSET;
	if (left + width > winW - TOOLTIP_INSET) {
		left = x - width - offsetX;
	}
	left = Math.max(TOOLTIP_INSET, Math.min(left, winW - width - TOOLTIP_INSET));
	top = Math.max(TOOLTIP_INSET, Math.min(top, winH - height - TOOLTIP_INSET));
	return { left, top };
}

function useClampedTooltipPosition(
	anchorX: number,
	anchorY: number,
	estimatedWidth: number,
	estimatedHeight: number,
	contentKey: string,
	offsetX = TOOLTIP_MARGIN,
) {
	const ref = useRef<HTMLDivElement>(null);
	const [position, setPosition] = useState(() =>
		clampTooltipPosition(anchorX, anchorY, estimatedWidth, estimatedHeight, offsetX),
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: contentKey re-measures tooltip size when rendered text changes
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) {
			setPosition(clampTooltipPosition(anchorX, anchorY, estimatedWidth, estimatedHeight, offsetX));
			return;
		}
		const rect = el.getBoundingClientRect();
		const width = rect.width > 0 ? rect.width : estimatedWidth;
		const height = rect.height > 0 ? rect.height : estimatedHeight;
		const next = clampTooltipPosition(anchorX, anchorY, width, height, offsetX);
		setPosition((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
	}, [anchorX, anchorY, estimatedWidth, estimatedHeight, contentKey, offsetX]);

	return { ref, left: position.left, top: position.top };
}

function serializeFilterSnapshot(snapshot: Partial<GraphFilterSnapshot>): string {
	return JSON.stringify({
		connectedOnly: snapshot.connectedOnly ?? false,
		selectedRound: snapshot.selectedRound ?? null,
		roundMode: snapshot.roundMode ?? "exact",
		activeRelationships: normalizeRelationships(snapshot.activeRelationships),
		searchQuery: snapshot.searchQuery ?? "",
	});
}

const NodeTooltip = memo(function NodeTooltip({
	data,
	agentMap,
	findings,
	findingIndexMap,
	theme,
}: {
	data: TooltipData;
	agentMap: AgentMap;
	findings: Finding[];
	findingIndexMap: Map<string, number>;
	theme: Theme;
}) {
	const isThesis = data.nodeType === "thesis";
	const confPct = pct(data.confidence);
	const descriptionPreview = data.description
		? resolveFindingUuidMentions(data.description, findings, findingIndexMap)
		: "";
	const contentKey = `${data.nodeType}|${data.title}|${descriptionPreview}|${data.tags?.length ?? 0}|${data.evidenceAgentIds?.length ?? 0}`;
	const tooltipOffsetX = Math.max(TOOLTIP_MARGIN, Math.ceil(data.radius ?? 0) + 12);
	const { ref, left, top } = useClampedTooltipPosition(
		data.x,
		data.y,
		TOOLTIP_WIDTH,
		TOOLTIP_EST_HEIGHT,
		contentKey,
		tooltipOffsetX,
	);

	return (
		<div
			ref={ref}
			className="hud-frosted pointer-events-none fixed z-50 w-[320px] max-w-[calc(100vw-24px)] animate-fade-in rounded-lg border px-3.5 py-2.5"
			style={{ left, top }}
		>
			<div className="mb-1.5 flex items-start justify-between gap-2">
				<div className="flex items-start gap-1.5 text-[12px] font-semibold leading-snug text-text-primary">
					{isThesis && <span className="shrink-0 text-thesis">★</span>}
					<span className="line-clamp-2">{data.title}</span>
				</div>
				<span className="shrink-0 rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-text-secondary">
					{confPct}%
				</span>
			</div>

			{descriptionPreview && (
				<p className="mb-2 line-clamp-2 text-[11px] leading-relaxed text-text-tertiary">{descriptionPreview}</p>
			)}

			{isThesis ? (
				<div className="space-y-1.5">
					<div className="flex flex-wrap items-center gap-1.5 text-[10px]">
						{data.emergence != null && data.emergence >= 2 && (
							<span
								className={`rounded px-1.5 py-0.5 font-semibold ${
									data.emergence >= 3 ? "emergence-badge-high" : "emergence-badge-low"
								}`}
							>
								{data.emergence}-agent convergence
							</span>
						)}
						{(data.supportVotes != null || data.challengeVotes != null) && (
							<span className="rounded bg-surface px-1.5 py-0.5 font-mono tabular-nums text-text-secondary">
								<span className="text-success">▲ {data.supportVotes ?? 0}</span>
								<span className="mx-1 text-text-quaternary">·</span>
								<span className="text-error">▼ {data.challengeVotes ?? 0}</span>
							</span>
						)}
						{data.evidenceCount != null && (
							<span className="font-mono tabular-nums text-text-quaternary">{data.evidenceCount} evidence</span>
						)}
					</div>
					{data.evidenceAgentIds && data.evidenceAgentIds.length > 0 && (
						<div className="flex flex-wrap items-center gap-1.5 text-[9.5px] text-text-tertiary">
							{data.evidenceAgentIds.map((agentId) => {
								const color = getAgentColor(agentId, agentMap, theme);
								return (
									<span key={agentId} className="inline-flex items-center gap-1">
										<span className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color }} />
										<span style={{ color }}>{getAgentShortLabel(agentId, agentMap)}</span>
									</span>
								);
							})}
						</div>
					)}
				</div>
			) : (
				<div className="space-y-1.5">
					<div className="flex flex-wrap items-center gap-1.5 text-[10px]">
						{data.agent && (
							<span
								className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold"
								style={{
									color: getAgentColor(data.agent, agentMap, theme),
									background: `color-mix(in srgb, ${getAgentColor(data.agent, agentMap, theme)} 12%, transparent)`,
								}}
							>
								<span className="status-dot-sm" style={{ color: getAgentColor(data.agent, agentMap, theme) }} />
								{getAgentShortLabel(data.agent, agentMap)}
							</span>
						)}
						{data.round != null && (
							<span className="rounded bg-surface px-1.5 py-0.5 font-mono tabular-nums text-text-tertiary">
								R{data.round}
							</span>
						)}
						{data.category && (
							<span className="max-w-[120px] truncate rounded bg-surface px-1.5 py-0.5 text-text-tertiary">
								{data.category}
							</span>
						)}
						{data.neighborCount > 0 && (
							<span className="font-mono tabular-nums text-text-quaternary">
								{data.neighborCount} link{data.neighborCount !== 1 ? "s" : ""}
							</span>
						)}
						{data.refCount != null && data.refCount > 0 && (
							<span className="font-mono tabular-nums text-text-quaternary">
								{data.refCount} ref{data.refCount !== 1 ? "s" : ""}
							</span>
						)}
					</div>
					{data.tags && data.tags.length > 0 && (
						<div className="flex flex-wrap gap-1">
							{data.tags.slice(0, 3).map((tag) => (
								<span key={tag} className="rounded bg-chip px-1.5 py-0.5 text-[9.5px] text-text-quaternary">
									{tag}
								</span>
							))}
						</div>
					)}
				</div>
			)}

			<div className="mt-1.5 text-[10px] text-text-quaternary">Click to inspect details</div>
		</div>
	);
});

const EdgeTooltip = memo(function EdgeTooltip({
	data,
	agentMap,
	findings,
	findingIndexMap,
	theme,
}: {
	data: EdgeTooltipData;
	agentMap: AgentMap;
	findings: Finding[];
	findingIndexMap: Map<string, number>;
	theme: Theme;
}) {
	const resolvedReasoning = data.reasoning ? resolveFindingUuidMentions(data.reasoning, findings, findingIndexMap) : "";
	const contentKey = `${data.fromTitle}|${data.toTitle}|${resolvedReasoning}|${data.relationship ?? ""}|${data.relevance ?? ""}|${data.pinned ? "1" : "0"}`;
	const { ref, left, top } = useClampedTooltipPosition(
		data.x,
		data.y,
		EDGE_TOOLTIP_WIDTH,
		EDGE_TOOLTIP_EST_HEIGHT,
		contentKey,
	);
	const palette = getGraphThemePalette(theme);
	const relColor = data.isEvidenceEdge
		? "var(--color-thesis)"
		: data.relationship
			? palette.relationships[data.relationship]
			: palette.defaultNode;
	const badgeLabel = data.isEvidenceEdge
		? data.relevance
			? `${data.relevance[0].toUpperCase()}${data.relevance.slice(1)} evidence`
			: "Evidence"
		: data.relationship
			? REL_LABELS[data.relationship]
			: "Connection";
	const strengthPct = data.strength != null ? pct(data.strength) : null;

	return (
		<div
			ref={ref}
			className="hud-frosted pointer-events-none fixed z-50 w-[340px] max-w-[calc(100vw-24px)] animate-fade-in rounded-lg border px-3.5 py-2.5"
			style={{ left, top }}
		>
			<div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
				<div className="flex flex-wrap items-center gap-1.5">
					<span
						className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold"
						style={{
							color: relColor,
							background: `color-mix(in srgb, ${relColor} 14%, transparent)`,
						}}
					>
						<span className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: relColor }} />
						{badgeLabel}
					</span>
					{strengthPct != null && (
						<span className="rounded bg-surface px-1.5 py-0.5 font-mono font-semibold tabular-nums text-text-secondary">
							{strengthPct}%
						</span>
					)}
					{data.isCrossAgent && (
						<span className="rounded border border-emergence-high-border bg-emergence-high-bg px-1.5 py-0.5 font-semibold text-emergence-high">
							Cross-agent
						</span>
					)}
				</div>
				{(data.createdBy || data.round != null) && (
					<div className="flex items-center gap-1 font-mono tabular-nums text-text-tertiary">
						{data.createdBy && (
							<span className="font-sans font-medium" style={{ color: getAgentColor(data.createdBy, agentMap, theme) }}>
								{getAgentShortLabel(data.createdBy, agentMap)}
							</span>
						)}
						{data.round != null && <span>R{data.round}</span>}
					</div>
				)}
			</div>

			<div className="mb-2 space-y-1 rounded-md border border-border/60 bg-surface/60 px-2.5 py-1.5 text-[11px]">
				<div className="flex items-center gap-1.5 text-text-primary">
					{data.fromAgent && (
						<span
							className="inline-block h-2 w-2 shrink-0 rounded-full"
							style={{ backgroundColor: getAgentColor(data.fromAgent, agentMap, theme) }}
						/>
					)}
					{data.fromLabel && (
						<span className="shrink-0 font-mono text-[10px] tabular-nums text-text-tertiary">#{data.fromLabel}</span>
					)}
					<span className="truncate font-medium">{data.fromTitle}</span>
				</div>
				<div className="flex items-center gap-1.5 text-text-primary">
					<span className="shrink-0 font-mono text-[10px] text-text-quaternary">→</span>
					{data.isEvidenceEdge ? (
						<span className="inline-block h-2 w-2 shrink-0 rotate-45 bg-thesis" />
					) : (
						data.toAgent && (
							<span
								className="inline-block h-2 w-2 shrink-0 rounded-full"
								style={{ backgroundColor: getAgentColor(data.toAgent, agentMap, theme) }}
							/>
						)
					)}
					{data.toLabel && (
						<span className="shrink-0 font-mono text-[10px] tabular-nums text-text-tertiary">
							{data.isEvidenceEdge ? data.toLabel : `#${data.toLabel}`}
						</span>
					)}
					<span className="truncate font-medium">{data.toTitle}</span>
				</div>
			</div>

			{resolvedReasoning && (
				<p className="line-clamp-3 text-[11px] leading-relaxed text-text-secondary">{resolvedReasoning}</p>
			)}
			{data.pinned && <div className="mt-1.5 text-[10px] text-text-quaternary">Click canvas or press Esc to close</div>}
		</div>
	);
});

interface ActiveFocusInfo {
	nodeId: string;
	entityId: string;
	isThesis: boolean;
	isVisible: boolean;
	badge: string;
	title: string;
	color: string;
}

interface GraphMobileHeaderProps {
	visibleFindingsCount: number;
	sigmaThesesCount: number;
	searchQuery: string;
	searchMatchCount: number;
	searchHintId: string;
	mobileSearchInputRef: React.RefObject<HTMLInputElement | null>;
	mobileFiltersBtnRef: React.RefObject<HTMLButtonElement | null>;
	mobileFiltersOpen: boolean;
	activePanelFilterCount: number;
	hasActiveFilters: boolean;
	onSearchQueryChange: (query: string) => void;
	onSearchKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
	onClearSearch: () => void;
	onToggleMobileFilters: () => void;
	onResetAllFilters: () => void;
}

const GraphMobileHeader = memo(function GraphMobileHeader({
	visibleFindingsCount,
	sigmaThesesCount,
	searchQuery,
	searchMatchCount,
	searchHintId,
	mobileSearchInputRef,
	mobileFiltersBtnRef,
	mobileFiltersOpen,
	activePanelFilterCount,
	hasActiveFilters,
	onSearchQueryChange,
	onSearchKeyDown,
	onClearSearch,
	onToggleMobileFilters,
	onResetAllFilters,
}: GraphMobileHeaderProps) {
	return (
		<div className="flex items-center gap-1.5 border-b border-border/60 px-2 py-1.5 lg:hidden">
			<span className="shrink-0 font-mono text-[10.5px] tabular-nums text-text-secondary">
				{visibleFindingsCount}f · {sigmaThesesCount}t
			</span>

			<div className="group relative flex min-w-0 flex-1 items-center">
				<svg
					aria-hidden="true"
					width="11"
					height="11"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
					className="pointer-events-none absolute left-2 text-text-quaternary transition-colors group-focus-within:text-accent"
				>
					<circle cx="11" cy="11" r="8" />
					<line x1="21" y1="21" x2="16.65" y2="16.65" />
				</svg>
				<input
					ref={mobileSearchInputRef}
					id="graph-node-search-mobile"
					name="graph-node-search-mobile"
					type="text"
					value={searchQuery}
					onChange={(e) => onSearchQueryChange(e.target.value)}
					onKeyDown={onSearchKeyDown}
					placeholder="Filter nodes..."
					aria-label="Filter graph nodes"
					aria-describedby={searchHintId}
					className="input-focus-halo min-h-[32px] pointer-coarse:min-h-11 w-full rounded-md border border-control-border bg-surface/50 py-1 pr-16 pointer-coarse:pr-20 pl-6 text-base text-text-primary placeholder:text-text-quaternary focus:bg-surface focus:outline-none lg:text-[11px]"
				/>
				{searchQuery && (
					<div className="absolute right-1 flex items-center gap-0.5">
						<span className="rounded bg-surface-hover px-1 font-mono text-[10px] tabular-nums text-text-tertiary">
							{searchMatchCount}
						</span>
						<button
							type="button"
							onClick={onClearSearch}
							aria-label="Clear node search"
							className="flex min-h-[28px] min-w-[28px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded text-text-tertiary hover:text-text-primary"
						>
							<CloseIcon className="h-3 w-3" />
						</button>
					</div>
				)}
			</div>

			<button
				ref={mobileFiltersBtnRef}
				type="button"
				aria-expanded={mobileFiltersOpen}
				aria-controls="graph-filter-panel"
				onClick={onToggleMobileFilters}
				className={`inline-flex min-h-[28px] pointer-coarse:min-h-11 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
					mobileFiltersOpen || activePanelFilterCount > 0
						? "border-accent-strong/50 bg-accent-strong/10 text-accent"
						: "border-control-border bg-surface/60 text-text-secondary"
				}`}
			>
				<span>Filters</span>
				{activePanelFilterCount > 0 && (
					<span className="rounded-full border border-accent-strong/30 bg-panel px-1.5 font-mono text-[10px] tabular-nums text-accent">
						{activePanelFilterCount}
					</span>
				)}
			</button>

			{hasActiveFilters && (
				<button
					type="button"
					onClick={onResetAllFilters}
					className="min-h-[28px] pointer-coarse:min-h-11 shrink-0 cursor-pointer rounded-md border border-control-border bg-surface px-2 py-1 text-[11px] font-medium text-text-secondary hover:text-text-primary"
				>
					Reset
				</button>
			)}
		</div>
	);
});

interface GraphFilterToolbarProps {
	theme: Theme;
	mobileFiltersOpen: boolean;
	mobileFiltersPanelRef: React.RefObject<HTMLDivElement | null>;
	mobileFiltersCloseBtnRef: React.RefObject<HTMLButtonElement | null>;
	visibleFindingsCount: number;
	sigmaThesesCount: number;
	connectionStats: ConnectionStats;
	activeRelationships: Set<ConnectionRelationship>;
	connectedOnly: boolean;
	hiddenCount: number;
	hasActiveFilters: boolean;
	availableRounds: number[];
	selectedRound: number | null;
	roundMode: RoundFilterMode;
	searchQuery: string;
	searchMatchCount: number;
	searchHintId: string;
	desktopSearchInputRef: React.RefObject<HTMLInputElement | null>;
	showIntegratedAgents: boolean;
	activeAgents: string[];
	agentMap: AgentMap;
	hiddenAgents: Set<string>;
	onCloseMobileFilters: () => void;
	onToggleRelationship: (rel: ConnectionRelationship) => void;
	onToggleConnectedOnly: () => void;
	onResetAllFilters: () => void;
	onSearchQueryChange: (query: string) => void;
	onSearchKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
	onClearSearch: () => void;
	onSelectAllRounds: () => void;
	onToggleRound: (round: number) => void;
	onSetRoundMode: (mode: RoundFilterMode) => void;
	onOpenAgent?: (agentId: AgentId) => void;
	onToggleAgent?: (agentId: AgentId) => void;
}

const GraphFilterToolbar = memo(function GraphFilterToolbar({
	theme,
	mobileFiltersOpen,
	mobileFiltersPanelRef,
	mobileFiltersCloseBtnRef,
	visibleFindingsCount,
	sigmaThesesCount,
	connectionStats,
	activeRelationships,
	connectedOnly,
	hiddenCount,
	hasActiveFilters,
	availableRounds,
	selectedRound,
	roundMode,
	searchQuery,
	searchMatchCount,
	searchHintId,
	desktopSearchInputRef,
	showIntegratedAgents,
	activeAgents,
	agentMap,
	hiddenAgents,
	onCloseMobileFilters,
	onToggleRelationship,
	onToggleConnectedOnly,
	onResetAllFilters,
	onSearchQueryChange,
	onSearchKeyDown,
	onClearSearch,
	onSelectAllRounds,
	onToggleRound,
	onSetRoundMode,
	onOpenAgent,
	onToggleAgent,
}: GraphFilterToolbarProps) {
	const relLegend = useMemo(() => getRelationshipLegend(theme), [theme]);
	const roundActiveIndex = selectedRound === null ? 0 : Math.max(0, availableRounds.indexOf(selectedRound) + 1);
	const roundRoving = useRovingTabIndex({
		count: availableRounds.length + 1,
		activeIndex: roundActiveIndex,
		orientation: "horizontal",
		onSelect: (index) => {
			if (index === 0) {
				if (selectedRound !== null) onSelectAllRounds();
				return;
			}
			const targetRound = availableRounds[index - 1];
			if (targetRound !== undefined && selectedRound !== targetRound) {
				onToggleRound(targetRound);
			}
		},
	});

	const roundModeRoving = useRovingTabIndex({
		count: 2,
		activeIndex: roundMode === "exact" ? 0 : 1,
		orientation: "horizontal",
		onSelect: (index) => onSetRoundMode(index === 0 ? "exact" : "cumulative"),
	});

	const toolbarContent = (
		<>
			<div className="flex items-center justify-between border-b border-border/60 px-2.5 py-1.5 lg:hidden">
				<span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-secondary">Graph Filters</span>
				<button
					ref={mobileFiltersCloseBtnRef}
					type="button"
					onClick={onCloseMobileFilters}
					aria-label="Close graph filters"
					className="flex min-h-[28px] min-w-[28px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface hover:text-text-primary"
				>
					<CloseIcon className="h-3.5 w-3.5" />
				</button>
			</div>
			<div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-border/60 px-2 py-1.5">
				<div className="hidden items-center gap-2 pr-0.5 lg:flex">
					<span className="flex items-center gap-1 text-[11px]">
						<svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10">
							<circle cx="5" cy="5" r="4" fill="var(--color-text-tertiary)" />
						</svg>
						<span className="text-text-quaternary">Finding</span>
						<span className="font-mono text-[10.5px] tabular-nums text-text-secondary">{visibleFindingsCount}</span>
					</span>
					<span className="flex items-center gap-1 text-[11px]">
						<svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10">
							<polygon points="5,0.5 9.5,5 5,9.5 0.5,5" fill="var(--color-thesis)" />
						</svg>
						<span className="text-text-quaternary">Thesis</span>
						<span className="font-mono text-[10.5px] tabular-nums text-text-secondary">{sigmaThesesCount}</span>
					</span>
				</div>

				<span className="hidden h-3 w-px bg-border/60 lg:inline-block" />

				{/* biome-ignore lint/a11y/useSemanticElements: toolbar button group avoids fieldset flex min-inline-size quirk */}
				<div role="group" aria-label="Filter by relationship" className="flex flex-wrap items-center gap-0.5">
					{relLegend.map((rel) => {
						const count = connectionStats[rel.key];
						const isActive = activeRelationships.has(rel.key);
						const isEmpty = count === 0 && !isActive;
						const isDimmed = activeRelationships.size > 0 && !isActive;
						return (
							<button
								key={rel.key}
								type="button"
								disabled={isEmpty}
								aria-pressed={isActive}
								onClick={() => onToggleRelationship(rel.key)}
								className={`inline-flex min-h-[28px] pointer-coarse:min-h-11 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition-[background-color,border-color,opacity] ${
									isEmpty
										? "cursor-default border-transparent bg-transparent opacity-45"
										: isActive
											? "cursor-pointer border-current bg-surface shadow-sm"
											: `cursor-pointer border-transparent bg-transparent hover:border-border/70 hover:bg-surface/50 ${
													isDimmed ? "opacity-85 hover:opacity-100" : ""
												}`
								}`}
								style={{ color: rel.color }}
								title={
									isEmpty
										? `No ${rel.label.toLowerCase()} edges in current view`
										: `Filter graph edges by ${rel.label.toLowerCase()}`
								}
							>
								<span className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: rel.color }} />
								<span>{rel.label}</span>
								<span
									className={`font-mono text-[10px] tabular-nums ${
										isEmpty ? "text-text-quaternary" : "text-text-secondary"
									}`}
								>
									{count}
								</span>
							</button>
						);
					})}
				</div>

				<div className="ml-auto flex items-center gap-1">
					<button
						type="button"
						aria-pressed={connectedOnly}
						onClick={onToggleConnectedOnly}
						title="Toggle connected-only findings (l)"
						className={`min-h-[28px] pointer-coarse:min-h-11 shrink-0 cursor-pointer rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
							connectedOnly
								? "border-accent-strong/50 bg-accent-strong/10 text-accent"
								: "border-control-border bg-transparent text-text-tertiary hover:text-text-primary"
						}`}
					>
						Linked
						{connectedOnly && hiddenCount > 0 && <span className="ml-1 text-text-tertiary">+{hiddenCount}</span>}
					</button>
					{hasActiveFilters && (
						<button
							type="button"
							onClick={onResetAllFilters}
							className="hidden min-h-[28px] pointer-coarse:min-h-11 shrink-0 cursor-pointer items-center rounded-md border border-control-border bg-surface px-2 py-0.5 text-[11px] font-medium text-text-secondary transition-colors hover:border-accent/40 hover:text-text-primary lg:inline-flex"
						>
							Reset filters
						</button>
					)}
				</div>
			</div>

			<div
				className={`${availableRounds.length > 1 ? "flex" : "hidden lg:flex"} flex-wrap items-center justify-between gap-2 border-b border-border px-2 py-1.5`}
			>
				<div className="group relative hidden min-w-[180px] max-w-sm flex-1 items-center lg:flex">
					<svg
						aria-hidden="true"
						width="12"
						height="12"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
						className="pointer-events-none absolute left-2.5 text-text-quaternary transition-colors group-focus-within:text-accent"
					>
						<circle cx="11" cy="11" r="8" />
						<line x1="21" y1="21" x2="16.65" y2="16.65" />
					</svg>
					<input
						ref={desktopSearchInputRef}
						id="graph-node-search"
						name="graph-node-search"
						type="text"
						value={searchQuery}
						onChange={(e) => onSearchQueryChange(e.target.value)}
						onKeyDown={onSearchKeyDown}
						placeholder="Filter nodes... (/)"
						aria-label="Filter graph nodes"
						aria-describedby={searchHintId}
						className="input-focus-halo min-h-[28px] w-full rounded-md border border-control-border bg-surface/50 py-1 pr-16 pl-7 text-[11.5px] text-text-primary placeholder:text-text-quaternary focus:bg-surface focus:outline-none pointer-coarse:min-h-11 pointer-coarse:pr-20 pointer-coarse:text-base"
					/>
					{searchQuery && (
						<div className="absolute right-1 flex items-center gap-1">
							<span className="rounded bg-surface-hover px-1 font-mono text-[10px] tabular-nums text-text-tertiary">
								{searchMatchCount}
							</span>
							<button
								type="button"
								onClick={onClearSearch}
								aria-label="Clear node search"
								className="flex min-h-[28px] min-w-[28px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded text-text-tertiary hover:text-text-primary"
							>
								<CloseIcon className="h-3 w-3" />
							</button>
						</div>
					)}
				</div>

				{availableRounds.length > 1 && (
					<div className="flex flex-wrap items-center gap-1.5 lg:ml-auto">
						<div role="radiogroup" aria-label="Filter by round" className="flex flex-wrap items-center gap-1">
							{/* biome-ignore lint/a11y/useSemanticElements: segmented toolbar radio pills use roving buttons */}
							<button
								type="button"
								role="radio"
								aria-checked={selectedRound === null}
								onClick={onSelectAllRounds}
								{...roundRoving.getItemProps(0)}
								className={`min-h-[28px] min-w-[28px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer rounded px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
									selectedRound === null
										? "bg-surface-hover font-semibold text-text-primary"
										: "text-text-tertiary hover:text-text-primary"
								}`}
							>
								All
							</button>
							{availableRounds.map((r, index) => (
								// biome-ignore lint/a11y/useSemanticElements: segmented toolbar radio pills use roving buttons
								<button
									key={r}
									type="button"
									role="radio"
									aria-checked={selectedRound === r}
									onClick={() => onToggleRound(r)}
									{...roundRoving.getItemProps(index + 1)}
									className={`min-h-[28px] min-w-[28px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer rounded px-2 py-0.5 font-mono text-[10.5px] tabular-nums transition-colors ${
										selectedRound === r
											? "bg-accent-strong/14 font-semibold text-accent"
											: "text-text-tertiary hover:text-text-primary"
									}`}
								>
									R{r}
								</button>
							))}
						</div>

						{selectedRound !== null && (
							<div
								role="radiogroup"
								aria-label="Round filter mode"
								className="inline-flex items-center rounded border border-border/70 bg-surface/60 p-0.5"
							>
								{/* biome-ignore lint/a11y/useSemanticElements: segmented toolbar radio pills use roving buttons */}
								<button
									type="button"
									role="radio"
									aria-checked={roundMode === "exact"}
									onClick={() => onSetRoundMode("exact")}
									{...roundModeRoving.getItemProps(0)}
									className={`min-h-[28px] pointer-coarse:min-h-11 cursor-pointer rounded px-2 py-0.5 font-mono text-[10px] tabular-nums transition-colors ${
										roundMode === "exact"
											? "bg-accent-strong/14 font-semibold text-accent"
											: "text-text-tertiary hover:text-text-primary"
									}`}
								>
									Only R{selectedRound}
								</button>
								{/* biome-ignore lint/a11y/useSemanticElements: segmented toolbar radio pills use roving buttons */}
								<button
									type="button"
									role="radio"
									aria-checked={roundMode === "cumulative"}
									onClick={() => onSetRoundMode("cumulative")}
									{...roundModeRoving.getItemProps(1)}
									className={`min-h-[28px] pointer-coarse:min-h-11 cursor-pointer rounded px-2 py-0.5 font-mono text-[10px] tabular-nums transition-colors ${
										roundMode === "cumulative"
											? "bg-accent-strong/14 font-semibold text-accent"
											: "text-text-tertiary hover:text-text-primary"
									}`}
								>
									Through R{selectedRound}
								</button>
							</div>
						)}
					</div>
				)}
			</div>

			{showIntegratedAgents && activeAgents.length > 0 && onOpenAgent && onToggleAgent && (
				<div className="flex flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1">
					{activeAgents.map((id) => {
						const color = getAgentColor(id, agentMap, theme);
						const fullLabel = getAgentLabel(id, agentMap);
						const shortLabel = getAgentShortLabel(id, agentMap);
						const isHidden = hiddenAgents.has(id);
						return (
							<div
								key={id}
								className={`inline-flex shrink-0 items-center gap-0.5 rounded-md border px-1 py-0.5 transition-colors hover:border-border/80 hover:bg-surface/80 ${
									isHidden ? "border-dashed border-border-light bg-surface/40" : "border-border bg-surface/65"
								}`}
							>
								<button
									type="button"
									onClick={() => onOpenAgent(id)}
									onContextMenu={(e) => {
										e.preventDefault();
										onToggleAgent(id);
									}}
									className="flex min-h-[24px] pointer-coarse:min-h-11 cursor-pointer items-center gap-1 border-none bg-transparent px-1 py-0.5 text-[11px]"
									title={`Inspect ${fullLabel} findings · Right-click to toggle visibility`}
								>
									<span
										className="inline-block h-2 w-2 shrink-0 rounded-full"
										style={{ backgroundColor: isHidden ? "var(--color-text-quaternary)" : color }}
									/>
									<span
										className={`whitespace-nowrap font-medium ${isHidden ? "line-through text-text-quaternary" : ""}`}
										style={isHidden ? undefined : { color }}
									>
										{shortLabel}
									</span>
								</button>
								<button
									type="button"
									aria-pressed={!isHidden}
									aria-label={`${fullLabel} visible on graph`}
									title={isHidden ? `Show ${fullLabel} on graph` : `Hide ${fullLabel} from graph`}
									onClick={() => onToggleAgent(id)}
									className="flex min-h-[24px] min-w-[24px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 shrink-0 cursor-pointer items-center justify-center rounded text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
								>
									{isHidden ? <EyeOffIcon className="h-3 w-3" /> : <EyeIcon className="h-3 w-3" />}
								</button>
							</div>
						);
					})}
				</div>
			)}
		</>
	);

	if (mobileFiltersOpen) {
		return (
			<div
				ref={mobileFiltersPanelRef}
				id="graph-filter-panel"
				role="dialog"
				aria-label="Graph filters"
				className="hud-frosted absolute inset-x-0 top-0 z-30 flex max-h-[65%] flex-col overflow-y-auto scrollbar-thin overscroll-contain border-b lg:static lg:z-auto lg:flex lg:max-h-none lg:overflow-visible lg:border-b-0 lg:bg-transparent lg:shadow-none lg:backdrop-blur-none"
			>
				{toolbarContent}
			</div>
		);
	}

	return (
		<div
			ref={mobileFiltersPanelRef}
			id="graph-filter-panel"
			className="hidden flex-col lg:static lg:z-auto lg:flex lg:max-h-none lg:overflow-visible lg:border-b-0 lg:bg-transparent lg:shadow-none"
		>
			{toolbarContent}
		</div>
	);
});

const GraphFocusPill = memo(function GraphFocusPill({
	pillRef,
	info,
	isPersistentThesis,
	canClearFocus,
	onCenterFocus,
	onRevealFocus,
	onInspectFocus,
	onClearFocus,
}: {
	pillRef: React.RefObject<HTMLDivElement | null>;
	info: ActiveFocusInfo;
	isPersistentThesis: boolean;
	canClearFocus: boolean;
	onCenterFocus: () => void;
	onRevealFocus: () => void;
	onInspectFocus: () => void;
	onClearFocus: () => void;
}) {
	return (
		<div
			ref={pillRef}
			className="hud-frosted animate-fade-in absolute top-3 left-3 z-20 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px]"
		>
			<span className="inline-flex min-w-0 items-center gap-1.5">
				{info.isThesis ? (
					<span className="inline-block h-2 w-2 shrink-0 rotate-45 bg-thesis" />
				) : (
					<span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: info.color }} />
				)}
				<span className="shrink-0 font-mono text-[10px] font-semibold tabular-nums text-text-secondary">
					{info.badge}
				</span>
				<span className="max-w-[160px] truncate font-medium text-text-primary sm:max-w-[240px]" title={info.title}>
					{info.title}
				</span>
			</span>
			{!info.isVisible && (
				<span className="rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium text-warning">
					Hidden by filters
				</span>
			)}
			<span className="hidden h-3 w-px bg-border/70 sm:inline-block" />
			<div className="flex items-center gap-1">
				{info.isVisible ? (
					<button
						type="button"
						title={info.isThesis && isPersistentThesis ? "Fit camera to thesis cluster" : "Center camera on node"}
						onClick={onCenterFocus}
						className="min-h-[28px] pointer-coarse:min-h-11 cursor-pointer rounded border border-control-border bg-surface/80 px-2 py-0.5 text-[10.5px] font-medium text-text-secondary transition-colors hover:border-text-quaternary hover:text-text-primary"
					>
						{info.isThesis && isPersistentThesis ? "Fit cluster" : "Center"}
					</button>
				) : (
					<button
						type="button"
						title="Reset filters to reveal this node on the graph"
						onClick={onRevealFocus}
						className="min-h-[28px] pointer-coarse:min-h-11 cursor-pointer rounded border border-warning/40 bg-warning/15 px-2 py-0.5 text-[10.5px] font-medium text-warning transition-colors hover:bg-warning/25"
					>
						Reveal
					</button>
				)}
				<button
					type="button"
					onClick={onInspectFocus}
					className="min-h-[28px] pointer-coarse:min-h-11 cursor-pointer rounded border border-accent-strong/40 bg-accent-strong/10 px-2 py-0.5 text-[10.5px] font-medium text-accent transition-colors hover:bg-accent-strong/20"
				>
					Inspect
				</button>
				{canClearFocus && (
					<button
						type="button"
						onClick={onClearFocus}
						className="min-h-[28px] pointer-coarse:min-h-11 cursor-pointer rounded border border-control-border bg-transparent px-2 py-0.5 text-[10.5px] font-medium text-text-secondary transition-colors hover:border-text-quaternary hover:text-text-primary"
					>
						Clear focus
					</button>
				)}
			</div>
		</div>
	);
});

const GraphZoomControls = memo(function GraphZoomControls({
	controlsRef,
	legendId,
	legendOpen,
	legendButtonRef,
	onZoomIn,
	onZoomOut,
	onFitVisibleNodes,
	onToggleLegend,
}: {
	controlsRef: React.RefObject<HTMLDivElement | null>;
	legendId: string;
	legendOpen: boolean;
	legendButtonRef: React.RefObject<HTMLButtonElement | null>;
	onZoomIn: () => void;
	onZoomOut: () => void;
	onFitVisibleNodes: () => void;
	onToggleLegend: () => void;
}) {
	return (
		<div ref={controlsRef} className="absolute bottom-3 left-3 z-20 flex flex-col gap-1">
			<button
				type="button"
				onClick={onZoomIn}
				className="btn-icon hud-frosted"
				title="Zoom in (+)"
				aria-label="Zoom in"
			>
				<svg
					aria-hidden="true"
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
				>
					<line x1="12" y1="5" x2="12" y2="19" />
					<line x1="5" y1="12" x2="19" y2="12" />
				</svg>
			</button>
			<button
				type="button"
				onClick={onZoomOut}
				className="btn-icon hud-frosted"
				title="Zoom out (-)"
				aria-label="Zoom out"
			>
				<svg
					aria-hidden="true"
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
				>
					<line x1="5" y1="12" x2="19" y2="12" />
				</svg>
			</button>
			<button
				type="button"
				onClick={onFitVisibleNodes}
				className="btn-icon hud-frosted"
				title="Reset view (0)"
				aria-label="Reset graph view"
			>
				<svg
					aria-hidden="true"
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
				>
					<path d="M3 8V5a2 2 0 0 1 2-2h3" />
					<path d="M16 3h3a2 2 0 0 1 2 2v3" />
					<path d="M21 16v3a2 2 0 0 1-2 2h-3" />
					<path d="M8 21H5a2 2 0 0 1-2-2v-3" />
				</svg>
			</button>
			<button
				ref={legendButtonRef}
				type="button"
				aria-expanded={legendOpen}
				aria-controls={legendOpen ? legendId : undefined}
				aria-haspopup="dialog"
				onClick={onToggleLegend}
				className={`btn-icon hud-frosted ${legendOpen ? "border-accent/50 bg-surface-hover text-accent" : ""}`}
				title="Graph visual legend"
				aria-label="Legend"
			>
				<svg
					aria-hidden="true"
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
				>
					<circle cx="12" cy="12" r="10" />
					<line x1="12" y1="16" x2="12" y2="12" />
					<line x1="12" y1="8" x2="12.01" y2="8" />
				</svg>
			</button>
		</div>
	);
});

const GraphVisualLegend = memo(function GraphVisualLegend({
	theme,
	legendId,
	legendRef,
	legendCloseButtonRef,
	onClose,
}: {
	theme: Theme;
	legendId: string;
	legendRef: React.RefObject<HTMLDivElement | null>;
	legendCloseButtonRef: React.RefObject<HTMLButtonElement | null>;
	onClose: () => void;
}) {
	const relLegend = useMemo(() => getRelationshipLegend(theme), [theme]);
	return (
		<div
			ref={legendRef}
			id={legendId}
			role="dialog"
			aria-label="Graph visual legend"
			className="hud-frosted animate-fade-in absolute bottom-3 left-14 pointer-coarse:left-16 z-30 max-h-[calc(100%-24px)] w-[276px] max-w-[calc(100%-68px)] pointer-coarse:max-w-[calc(100%-76px)] overflow-y-auto scrollbar-thin overscroll-contain rounded-xl border p-3.5 text-[11px]"
		>
			<div className="mb-2.5 flex items-center justify-between">
				<span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-secondary">Visual Legend</span>
				<button
					ref={legendCloseButtonRef}
					type="button"
					onClick={onClose}
					aria-label="Close legend"
					className="flex min-h-[28px] min-w-[28px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface hover:text-text-primary"
				>
					<CloseIcon />
				</button>
			</div>

			<div className="space-y-2.5">
				<div className="space-y-1.5">
					<div className="flex items-start gap-2">
						<svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" className="mt-1 shrink-0">
							<circle cx="5" cy="5" r="4" fill="var(--color-accent)" />
						</svg>
						<div>
							<span className="font-semibold text-text-primary">Circle — Finding</span>
							<p className="text-[10.5px] leading-snug text-text-tertiary">
								Sized by confidence, colored by specialist agent.
							</p>
						</div>
					</div>

					<div className="flex items-start gap-2">
						<svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" className="mt-1 shrink-0">
							<polygon points="5,0.5 9.5,5 5,9.5 0.5,5" fill="var(--color-thesis)" />
						</svg>
						<div>
							<span className="font-semibold text-text-primary">Diamond — Thesis</span>
							<p className="text-[10.5px] leading-snug text-text-tertiary">
								Amber/gold marks multi-agent convergence (bright gold for 3+ agents).
							</p>
						</div>
					</div>
				</div>

				<div className="border-t border-border pt-2">
					<div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-text-tertiary">
						Arrow Colors
					</div>
					<div className="grid grid-cols-2 gap-1.5">
						{relLegend.map((rel) => (
							<div key={rel.key} className="flex items-center gap-1.5">
								<span className="inline-block h-0.5 w-3.5 rounded-full" style={{ backgroundColor: rel.color }} />
								<span className="font-medium" style={{ color: rel.color }}>
									{rel.label}
								</span>
							</div>
						))}
					</div>
					<p className="mt-1.5 text-[10.5px] leading-snug text-text-tertiary">
						Cross-agent links render thicker and brighter; contradictions stay elevated on top.
					</p>
				</div>

				<div className="border-t border-border pt-2 text-[10px] leading-snug text-text-tertiary">
					Hover nodes or arrows to inspect · Click any node to open details · Drag to pan, scroll to zoom.
				</div>
			</div>
		</div>
	);
});

export const KnowledgeGraph = memo(function KnowledgeGraph({
	findings,
	connections,
	theses,
	agentMeta,
	hiddenAgents = EMPTY_HIDDEN,
	onOpenThesis,
	onOpenFinding,
	onOpenAgent,
	onToggleAgent,
	onResetHiddenAgents,
	highlightedThesisId: highlightedThesisIdProp,
	selectedGraphThesisId: selectedGraphThesisIdProp,
	pinnedPositions,
	initialFilters,
	onFiltersChange,
	focusedNodeId,
	onClearFocusNode,
	viewKey,
}: Props) {
	const { theme } = useTheme();
	const searchHintId = useId();
	const legendId = useId();
	const containerRef = useRef<HTMLDivElement>(null);
	const focusPillRef = useRef<HTMLDivElement>(null);
	const zoomControlsRef = useRef<HTMLDivElement>(null);
	const desktopSearchInputRef = useRef<HTMLInputElement>(null);
	const mobileSearchInputRef = useRef<HTMLInputElement>(null);
	const mobileFiltersBtnRef = useRef<HTMLButtonElement>(null);
	const mobileFiltersPanelRef = useRef<HTMLDivElement>(null);
	const mobileFiltersCloseBtnRef = useRef<HTMLButtonElement>(null);
	const legendRef = useRef<HTMLDivElement>(null);
	const legendButtonRef = useRef<HTMLButtonElement>(null);
	const legendCloseButtonRef = useRef<HTMLButtonElement>(null);
	const searchCycleIndexRef = useRef(-1);

	const [connectedOnly, setConnectedOnly] = useState(() => initialFilters?.connectedOnly ?? false);
	const [selectedRound, setSelectedRound] = useState<number | null>(() => initialFilters?.selectedRound ?? null);
	const [roundMode, setRoundMode] = useState<RoundFilterMode>(() => initialFilters?.roundMode ?? "exact");
	const [activeRelationships, setActiveRelationships] = useState<Set<ConnectionRelationship>>(
		() => new Set(normalizeRelationships(initialFilters?.activeRelationships)),
	);
	const [searchQuery, setSearchQuery] = useState(() => initialFilters?.searchQuery ?? "");
	const [searchFocusAnnouncement, setSearchFocusAnnouncement] = useState<string | null>(null);
	const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
	const [legendOpen, setLegendOpen] = useState(false);

	const onFiltersChangeRef = useRef(onFiltersChange);
	onFiltersChangeRef.current = onFiltersChange;
	const initialFiltersRef = useRef(initialFilters);
	initialFiltersRef.current = initialFilters;

	const initialFilterKey = initialFilters ? serializeFilterSnapshot(initialFilters) : null;
	const prevInitialFilterKeyRef = useRef<string | null>(initialFilterKey);
	const lastEmittedKeyRef = useRef<string>(
		serializeFilterSnapshot({
			connectedOnly: initialFilters?.connectedOnly ?? false,
			selectedRound: initialFilters?.selectedRound ?? null,
			roundMode: initialFilters?.roundMode ?? "exact",
			activeRelationships: initialFilters?.activeRelationships ?? [],
			searchQuery: initialFilters?.searchQuery ?? "",
		}),
	);

	useEffect(() => {
		if (initialFilterKey === null) {
			prevInitialFilterKeyRef.current = null;
			return;
		}
		if (initialFilterKey === prevInitialFilterKeyRef.current) return;
		prevInitialFilterKeyRef.current = initialFilterKey;
		if (initialFilterKey === lastEmittedKeyRef.current) return;

		const next = initialFiltersRef.current;
		lastEmittedKeyRef.current = initialFilterKey;
		setConnectedOnly(next?.connectedOnly ?? false);
		setSelectedRound(next?.selectedRound ?? null);
		setRoundMode(next?.roundMode ?? "exact");
		setActiveRelationships(new Set(normalizeRelationships(next?.activeRelationships)));
		setSearchQuery(next?.searchQuery ?? "");
	}, [initialFilterKey]);

	const orderedActiveRelationships = useMemo(
		() => REL_KEYS.map((r) => r.key).filter((k) => activeRelationships.has(k)),
		[activeRelationships],
	);

	useEffect(() => {
		const snapshot: GraphFilterSnapshot = {
			connectedOnly,
			selectedRound,
			roundMode,
			activeRelationships: orderedActiveRelationships,
			searchQuery,
		};
		const key = serializeFilterSnapshot(snapshot);
		if (key === lastEmittedKeyRef.current) return;
		lastEmittedKeyRef.current = key;
		onFiltersChangeRef.current?.(snapshot);
	}, [connectedOnly, selectedRound, roundMode, orderedActiveRelationships, searchQuery]);

	const storeHighlightedThesisId = useAppStore((s) => s.highlightedThesisId);
	const storeSelectedGraphThesisId = useAppStore((s) => s.selectedGraphThesisId);
	const storeReplayMode = useAppStore((s) => s.replayMode);
	const storeSelectedTaskId = useAppStore((s) => s.selectedTaskId);
	const storeArchivedTaskId = useAppStore((s) => s.archivedState?.taskId ?? null);
	const storeThesisOverlay = useAppStore((s) => s.thesisOverlay);
	const storeFindingOverlay = useAppStore((s) => s.findingOverlay);
	const storeActiveAgentId = useAppStore((s) => s.activeAgentId);
	const storeMobileTab = useAppStore((s) => s.mobileTab);
	const storeGraphFocusNonce = useAppStore((s) => s.graphFocusNonce);
	const highlightedThesisId =
		highlightedThesisIdProp !== undefined ? highlightedThesisIdProp : storeHighlightedThesisId;
	const selectedGraphThesisId =
		selectedGraphThesisIdProp !== undefined ? selectedGraphThesisIdProp : storeSelectedGraphThesisId;

	const toggleRelationship = useCallback((rel: ConnectionRelationship) => {
		setActiveRelationships((prev) => {
			const next = new Set(prev);
			if (next.has(rel)) next.delete(rel);
			else next.add(rel);
			return next;
		});
	}, []);

	const {
		agentMap,
		activeAgents,
		availableRounds,
		agentColorFn,
		findingIndexMap,
		thesisIndexMap,
		neighbors,
		visibleFindings,
		visibleConnections,
		visibleTheses,
		searchMatchIds,
		fingerprintStr,
		thesisEvidenceSets,
		hiddenCount,
		connectionStats,
	} = useGraphData({
		findings,
		connections,
		theses,
		agentMeta,
		hiddenAgents,
		connectedOnly,
		selectedRound,
		roundMode,
		activeRelationships,
		searchQuery,
		theme,
	});

	const activeAgentSet = useMemo(() => new Set(activeAgents), [activeAgents]);
	const effectiveHiddenCount = useMemo(() => {
		let count = 0;
		for (const id of hiddenAgents) {
			if (activeAgentSet.has(id)) count++;
		}
		return count;
	}, [hiddenAgents, activeAgentSet]);

	useEffect(() => {
		if (
			selectedRound !== null &&
			availableRounds.length > 0 &&
			resolveEffectiveRound(selectedRound, availableRounds) === null
		) {
			setSelectedRound(null);
			setRoundMode("exact");
		}
	}, [selectedRound, availableRounds]);

	useEffect(() => {
		if (storeReplayMode || pinnedPositions) return;
		if (!storeSelectedTaskId || storeArchivedTaskId !== storeSelectedTaskId) return;
		if (findings.length === 0 && theses.length === 0) return;

		const validFindingIds = new Set(findings.map((f) => f.id));
		const validThesisIds = new Set(theses.map((t) => t.id));
		const validAgentIds = new Set<string>([...activeAgents, ...agentMeta.map((m) => m.id)]);

		const hasInvalidRound =
			selectedRound !== null &&
			availableRounds.length > 0 &&
			resolveEffectiveRound(selectedRound, availableRounds) === null;
		if (hasInvalidRound) {
			setSelectedRound(null);
			setRoundMode("exact");
		}

		const hasInvalidFocus =
			(focusedNodeId != null &&
				(focusedNodeId.startsWith("thesis:")
					? !validThesisIds.has(focusedNodeId.slice(7))
					: !validFindingIds.has(focusedNodeId))) ||
			(selectedGraphThesisId != null && !validThesisIds.has(selectedGraphThesisId));
		const hasInvalidHidden = [...hiddenAgents].some((id) => !validAgentIds.has(id));

		if (hasInvalidFocus || hasInvalidHidden || hasInvalidRound) {
			useAppStore.getState().validateFocusAndFilters({
				findingIds: validFindingIds,
				thesisIds: validThesisIds,
				agentIds: validAgentIds,
				availableRounds,
			});
		}
	}, [
		storeReplayMode,
		pinnedPositions,
		storeSelectedTaskId,
		storeArchivedTaskId,
		findings,
		theses,
		activeAgents,
		agentMeta,
		availableRounds,
		selectedRound,
		hiddenAgents,
		focusedNodeId,
		selectedGraphThesisId,
	]);

	const showIntegratedAgents = !!onOpenAgent && !!onToggleAgent;

	const hasActiveFilters =
		effectiveHiddenCount > 0 ||
		activeRelationships.size > 0 ||
		selectedRound !== null ||
		connectedOnly ||
		searchQuery.trim().length > 0;

	const activePanelFilterCount =
		activeRelationships.size +
		(selectedRound !== null ? 1 : 0) +
		(connectedOnly ? 1 : 0) +
		(showIntegratedAgents ? effectiveHiddenCount : 0);

	const resetAllFilters = useCallback(() => {
		setConnectedOnly(false);
		setSelectedRound(null);
		setRoundMode("exact");
		setActiveRelationships(new Set());
		setSearchQuery("");
		onResetHiddenAgents?.();
	}, [onResetHiddenAgents]);

	const handleSearchQueryChange = useCallback(
		(nextQuery: string) => {
			setSearchQuery(nextQuery);
			if (nextQuery.trim().length > 0 && selectedGraphThesisId) {
				if (selectedGraphThesisIdProp === undefined) {
					useAppStore.getState().setSelectedGraphThesis(null);
				} else {
					onClearFocusNode?.();
				}
			}
		},
		[selectedGraphThesisId, selectedGraphThesisIdProp, onClearFocusNode],
	);

	const sigmaTheses = visibleFindings.length === 0 ? [] : visibleTheses;

	const orderedSearchMatches = useMemo(() => {
		if (!searchMatchIds || searchMatchIds.size === 0) return [];
		const matches: string[] = [];
		for (const f of visibleFindings) {
			if (searchMatchIds.has(f.id)) matches.push(f.id);
		}
		for (const t of sigmaTheses) {
			const id = `thesis:${t.id}`;
			if (searchMatchIds.has(id)) matches.push(id);
		}
		return matches;
	}, [searchMatchIds, visibleFindings, sigmaTheses]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset match cycle cursor when search query or matches change
	useEffect(() => {
		searchCycleIndexRef.current = -1;
		setSearchFocusAnnouncement(null);
	}, [searchQuery, orderedSearchMatches]);

	const externalHighlight = selectedGraphThesisId
		? `thesis:${selectedGraphThesisId}`
		: highlightedThesisId
			? `thesis:${highlightedThesisId}`
			: (focusedNodeId ?? null);

	const {
		hoveredNode,
		hoveredEdge,
		tooltipData,
		edgeTooltipData,
		webglError,
		retryInit,
		zoomIn,
		zoomOut,
		fitVisibleNodes,
		focusNode,
		cancelPendingFocus,
		clearPinnedEdge,
	} = useSigmaInstance({
		containerRef,
		focusPillRef,
		zoomControlsRef,
		visibleFindings,
		connections: visibleConnections,
		theses: sigmaTheses,
		agentColorFn,
		neighbors,
		thesisEvidenceSets,
		fingerprintStr,
		findingIndexMap,
		thesisIndexMap,
		onOpenThesis,
		onOpenFinding,
		externalHighlight,
		persistentHighlight: !!selectedGraphThesisId,
		searchMatchIds,
		pinnedPositions,
		theme,
	});

	const isEdgePinned = Boolean(edgeTooltipData?.pinned);

	useEffect(() => {
		if (storeThesisOverlay || storeFindingOverlay || storeActiveAgentId) {
			clearPinnedEdge();
		}
	}, [storeThesisOverlay, storeFindingOverlay, storeActiveAgentId, clearPinnedEdge]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: tab/pane switch dismisses popovers and pinned edge tooltip
	useEffect(() => {
		clearPinnedEdge();
		setLegendOpen(false);
		setMobileFiltersOpen(false);
	}, [storeMobileTab, viewKey, clearPinnedEdge]);

	const handleSearchKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLInputElement>) => {
			if (isComposingEvent(e.nativeEvent)) return;
			if (e.key !== "Enter" || orderedSearchMatches.length === 0) return;
			e.preventDefault();
			const count = orderedSearchMatches.length;
			const nextIdx =
				searchCycleIndexRef.current < 0 || searchCycleIndexRef.current >= count
					? e.shiftKey
						? count - 1
						: 0
					: e.shiftKey
						? (searchCycleIndexRef.current - 1 + count) % count
						: (searchCycleIndexRef.current + 1) % count;
			searchCycleIndexRef.current = nextIdx;
			const targetNodeId = orderedSearchMatches[nextIdx];
			const targetTitle = targetNodeId.startsWith("thesis:")
				? (sigmaTheses.find((t) => t.id === targetNodeId.slice(7))?.title ?? "Thesis")
				: (visibleFindings.find((f) => f.id === targetNodeId)?.title ?? "Finding");
			setSearchFocusAnnouncement(`Focused match ${nextIdx + 1} of ${count}: ${targetTitle}`);
			if (useAppStore.getState().focusedNodeId === targetNodeId) {
				focusNode(targetNodeId);
			} else {
				useAppStore.getState().setFocusedNodeId(targetNodeId);
			}
		},
		[orderedSearchMatches, sigmaTheses, visibleFindings, focusNode],
	);

	const activeFocusNodeId = selectedGraphThesisId ? `thesis:${selectedGraphThesisId}` : (focusedNodeId ?? null);

	const activeFocusInfo = useMemo(() => {
		if (!activeFocusNodeId) return null;
		if (activeFocusNodeId.startsWith("thesis:")) {
			const thesisId = activeFocusNodeId.slice(7);
			const thesis = theses.find((t) => t.id === thesisId);
			if (!thesis) return null;
			const num = thesisIndexMap.get(thesisId);
			return {
				nodeId: activeFocusNodeId,
				entityId: thesisId,
				isThesis: true,
				isVisible: sigmaTheses.some((t) => t.id === thesisId),
				badge: num != null ? `T${num}` : "T",
				title: thesis.title,
				color: getGraphThemePalette(theme).thesisNode,
			};
		}
		const finding = findings.find((f) => f.id === activeFocusNodeId);
		if (!finding) return null;
		const num = findingIndexMap.get(activeFocusNodeId);
		return {
			nodeId: activeFocusNodeId,
			entityId: finding.id,
			isThesis: false,
			isVisible: visibleFindings.some((f) => f.id === finding.id),
			badge: num != null ? `#${num}` : "Node",
			title: finding.title,
			color: getAgentColor(finding.agent_id, agentMap, theme),
		};
	}, [
		activeFocusNodeId,
		theses,
		findings,
		sigmaTheses,
		visibleFindings,
		thesisIndexMap,
		findingIndexMap,
		agentMap,
		theme,
	]);

	const isFocusVisible = activeFocusInfo?.isVisible ?? false;

	const lastHandledFocusNonceRef = useRef(storeGraphFocusNonce);
	const prevFocusedFindingRef = useRef<string | null>(
		focusedNodeId && !selectedGraphThesisId && !focusedNodeId.startsWith("thesis:") ? focusedNodeId : null,
	);

	useEffect(() => {
		if (storeGraphFocusNonce === lastHandledFocusNonceRef.current) return;
		lastHandledFocusNonceRef.current = storeGraphFocusNonce;
		if (!activeFocusInfo?.isVisible) return;
		// When switching to a new finding, the finding-focus effect below frames it in the same commit.
		if (!selectedGraphThesisId && focusedNodeId && focusedNodeId !== prevFocusedFindingRef.current) {
			return;
		}
		focusNode(activeFocusInfo.nodeId);
	}, [storeGraphFocusNonce, activeFocusInfo, selectedGraphThesisId, focusedNodeId, focusNode]);

	useEffect(() => {
		if (!focusedNodeId || selectedGraphThesisId) {
			cancelPendingFocus();
			if (prevFocusedFindingRef.current && !selectedGraphThesisId) {
				fitVisibleNodes();
			}
			prevFocusedFindingRef.current = null;
			return;
		}
		prevFocusedFindingRef.current = focusedNodeId.startsWith("thesis:") ? null : focusedNodeId;
		if (!isFocusVisible) return;
		focusNode(focusedNodeId);
		return () => cancelPendingFocus();
	}, [focusedNodeId, selectedGraphThesisId, isFocusVisible, focusNode, cancelPendingFocus, fitVisibleNodes]);

	const canClearFocus = Boolean(
		(selectedGraphThesisIdProp === undefined && storeSelectedGraphThesisId) ||
			((focusedNodeId || selectedGraphThesisIdProp) && onClearFocusNode),
	);

	const handleClearFocus = useCallback(() => {
		const clearingStoreThesis = selectedGraphThesisIdProp === undefined && Boolean(storeSelectedGraphThesisId);
		if (focusedNodeId || selectedGraphThesisIdProp) {
			onClearFocusNode?.();
		}
		if (clearingStoreThesis && useAppStore.getState().selectedGraphThesisId !== null) {
			useAppStore.getState().setSelectedGraphThesis(null);
		} else if (!clearingStoreThesis && !focusedNodeId) {
			fitVisibleNodes();
		}
	}, [focusedNodeId, onClearFocusNode, selectedGraphThesisIdProp, storeSelectedGraphThesisId, fitVisibleNodes]);

	const handleCloseMobileFilters = useCallback(() => {
		setMobileFiltersOpen(false);
		mobileFiltersBtnRef.current?.focus();
	}, []);
	const handleCloseLegend = useCallback(() => {
		setLegendOpen(false);
		legendButtonRef.current?.focus();
	}, []);

	const hasStoreOverlay = Boolean(storeThesisOverlay || storeFindingOverlay || storeActiveAgentId);

	useFocusTrap(legendRef, {
		open: legendOpen,
		active: legendOpen && !hasStoreOverlay,
		initialFocusRef: legendCloseButtonRef,
		onEscape: handleCloseLegend,
		restoreFocus: false,
	});

	useFocusTrap(mobileFiltersPanelRef, {
		open: mobileFiltersOpen,
		active: mobileFiltersOpen && !legendOpen && !hasStoreOverlay,
		initialFocusRef: mobileFiltersCloseBtnRef,
		onEscape: handleCloseMobileFilters,
		restoreFocus: false,
	});

	useEffect(() => {
		if (!legendOpen) return;
		const onOutsidePointerDown = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (!target) return;
			if (legendRef.current?.contains(target) || legendButtonRef.current?.contains(target)) return;
			setLegendOpen(false);
		};
		document.addEventListener("pointerdown", onOutsidePointerDown);
		return () => {
			document.removeEventListener("pointerdown", onOutsidePointerDown);
		};
	}, [legendOpen]);

	useEffect(() => {
		if (!mobileFiltersOpen || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const mql = window.matchMedia("(min-width: 1024px)");
		if (mql.matches) {
			setMobileFiltersOpen(false);
			return;
		}
		const handleChange = (e: MediaQueryListEvent) => {
			if (e.matches) setMobileFiltersOpen(false);
		};
		mql.addEventListener("change", handleChange);
		return () => mql.removeEventListener("change", handleChange);
	}, [mobileFiltersOpen]);

	useEffect(() => {
		if (!mobileFiltersOpen) return;
		const onOutsidePointerDown = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (!target) return;
			if (mobileFiltersPanelRef.current?.contains(target) || mobileFiltersBtnRef.current?.contains(target)) {
				return;
			}
			setMobileFiltersOpen(false);
		};
		document.addEventListener("pointerdown", onOutsidePointerDown);
		return () => document.removeEventListener("pointerdown", onOutsidePointerDown);
	}, [mobileFiltersOpen]);

	useEffect(() => {
		if (!isEdgePinned || legendOpen || mobileFiltersOpen) return;
		const onPinnedEdgeEscape = (e: KeyboardEvent) => {
			if (isComposingEvent(e)) return;
			if (!containerRef.current || containerRef.current.offsetParent === null) return;
			if (e.key !== "Escape") return;
			const storeState = useAppStore.getState();
			if (
				storeState.thesisOverlay ||
				storeState.findingOverlay ||
				storeState.activeAgentId ||
				hasOpenModalOrMenu() ||
				document.querySelector("[data-cancel-confirm]") !== null
			) {
				return;
			}
			if (
				e.target instanceof Element &&
				(e.target.closest('[data-followup-chat="expanded"]') ||
					(e.target.closest("[data-followup-chat]") && isTypingTarget(e.target)))
			) {
				return;
			}
			e.preventDefault();
			e.stopImmediatePropagation();
			e.stopPropagation();
			clearPinnedEdge();
		};
		document.addEventListener("keydown", onPinnedEdgeEscape, true);
		return () => document.removeEventListener("keydown", onPinnedEdgeEscape, true);
	}, [isEdgePinned, legendOpen, mobileFiltersOpen, clearPinnedEdge]);

	useEffect(() => {
		const onSearchEscape = (e: KeyboardEvent) => {
			if (isComposingEvent(e)) return;
			if (!containerRef.current || containerRef.current.offsetParent === null) return;
			if (e.key !== "Escape" || legendOpen || mobileFiltersOpen || isEdgePinned) return;
			const storeState = useAppStore.getState();
			if (
				storeState.thesisOverlay ||
				storeState.findingOverlay ||
				storeState.activeAgentId ||
				hasOpenModalOrMenu() ||
				document.querySelector("[data-cancel-confirm]") !== null
			) {
				return;
			}
			const isSearchFocused =
				document.activeElement === desktopSearchInputRef.current ||
				document.activeElement === mobileSearchInputRef.current;
			if (!isSearchFocused) {
				if (!searchQuery) return;
				if (isTypingTarget(document.activeElement)) return;
				if (
					document.activeElement instanceof Element &&
					document.activeElement.closest('[data-followup-chat="expanded"]')
				) {
					return;
				}
			}
			e.preventDefault();
			e.stopImmediatePropagation();
			e.stopPropagation();
			if (isSearchFocused) {
				if (searchQuery) {
					setSearchQuery("");
				} else {
					(document.activeElement as HTMLElement).blur();
				}
			} else if (searchQuery) {
				setSearchQuery("");
			}
		};
		document.addEventListener("keydown", onSearchEscape, true);
		return () => document.removeEventListener("keydown", onSearchEscape, true);
	}, [legendOpen, mobileFiltersOpen, isEdgePinned, searchQuery]);

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.defaultPrevented || isComposingEvent(e)) return;
			if (!containerRef.current || containerRef.current.offsetParent === null) return;
			if (e.metaKey || e.ctrlKey || e.altKey) return;

			const storeState = useAppStore.getState();
			if (
				storeState.thesisOverlay ||
				storeState.findingOverlay ||
				storeState.activeAgentId ||
				hasOpenModalOrMenu() ||
				document.querySelector("[data-cancel-confirm]") !== null
			) {
				return;
			}

			if (e.key === "Escape") {
				if (legendOpen || mobileFiltersOpen || isEdgePinned) return;
				if (
					e.target instanceof Element &&
					(e.target.closest('[data-followup-chat="expanded"]') ||
						(e.target.closest("[data-followup-chat]") && isTypingTarget(e.target)))
				) {
					return;
				}
				if (focusedNodeId && !selectedGraphThesisId) {
					onClearFocusNode?.();
				}
				return;
			}

			if (legendOpen || mobileFiltersOpen || isTypingTarget(e.target)) return;

			if (e.key === "+" || e.key === "=") {
				e.preventDefault();
				zoomIn();
			} else if (e.key === "-") {
				e.preventDefault();
				zoomOut();
			} else if (e.key === "0") {
				e.preventDefault();
				fitVisibleNodes();
			} else if (e.key === "/" && !e.shiftKey) {
				e.preventDefault();
				const target =
					desktopSearchInputRef.current && desktopSearchInputRef.current.offsetParent !== null
						? desktopSearchInputRef.current
						: mobileSearchInputRef.current;
				target?.focus();
			} else if (!e.shiftKey && e.key.toLowerCase() === "l") {
				e.preventDefault();
				setConnectedOnly((v) => !v);
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [
		zoomIn,
		zoomOut,
		fitVisibleNodes,
		legendOpen,
		mobileFiltersOpen,
		isEdgePinned,
		focusedNodeId,
		selectedGraphThesisId,
		onClearFocusNode,
	]);

	const handleClearSearch = useCallback(() => {
		setSearchQuery("");
		const target =
			desktopSearchInputRef.current && desktopSearchInputRef.current.offsetParent !== null
				? desktopSearchInputRef.current
				: mobileSearchInputRef.current;
		target?.focus();
	}, []);
	const handleToggleMobileFilters = useCallback(() => setMobileFiltersOpen((v) => !v), []);
	const handleToggleConnectedOnly = useCallback(() => setConnectedOnly((v) => !v), []);
	const handleSelectAllRounds = useCallback(() => {
		setSelectedRound(null);
		setRoundMode("exact");
	}, []);
	const handleToggleRound = useCallback(
		(r: number) => {
			if (selectedRound === r) {
				setSelectedRound(null);
				setRoundMode("exact");
			} else {
				setSelectedRound(r);
			}
		},
		[selectedRound],
	);
	const handleToggleLegend = useCallback(() => setLegendOpen((v) => !v), []);
	const handleCenterFocus = useCallback(() => {
		if (activeFocusInfo) focusNode(activeFocusInfo.nodeId);
	}, [activeFocusInfo, focusNode]);
	const handleInspectFocus = useCallback(() => {
		if (!activeFocusInfo) return;
		if (activeFocusInfo.isThesis) onOpenThesis(activeFocusInfo.entityId);
		else onOpenFinding(activeFocusInfo.entityId);
	}, [activeFocusInfo, onOpenThesis, onOpenFinding]);

	if (findings.length === 0) return null;

	const canvasCursor = hoveredNode ? "pointer" : hoveredEdge ? "default" : "grab";
	const searchMatchCount = searchMatchIds?.size ?? 0;

	return (
		<div className="surface-card flex h-full flex-col overflow-hidden rounded-xl">
			<span id={searchHintId} className="sr-only">
				Press Enter to cycle matching nodes, Escape to clear
			</span>
			<GraphMobileHeader
				visibleFindingsCount={visibleFindings.length}
				sigmaThesesCount={sigmaTheses.length}
				searchQuery={searchQuery}
				searchMatchCount={searchMatchCount}
				searchHintId={searchHintId}
				mobileSearchInputRef={mobileSearchInputRef}
				mobileFiltersBtnRef={mobileFiltersBtnRef}
				mobileFiltersOpen={mobileFiltersOpen}
				activePanelFilterCount={activePanelFilterCount}
				hasActiveFilters={hasActiveFilters}
				onSearchQueryChange={handleSearchQueryChange}
				onSearchKeyDown={handleSearchKeyDown}
				onClearSearch={handleClearSearch}
				onToggleMobileFilters={handleToggleMobileFilters}
				onResetAllFilters={resetAllFilters}
			/>

			<div className="relative flex min-h-0 flex-1 flex-col">
				<GraphFilterToolbar
					theme={theme}
					mobileFiltersOpen={mobileFiltersOpen}
					mobileFiltersPanelRef={mobileFiltersPanelRef}
					mobileFiltersCloseBtnRef={mobileFiltersCloseBtnRef}
					visibleFindingsCount={visibleFindings.length}
					sigmaThesesCount={sigmaTheses.length}
					connectionStats={connectionStats}
					activeRelationships={activeRelationships}
					connectedOnly={connectedOnly}
					hiddenCount={hiddenCount}
					hasActiveFilters={hasActiveFilters}
					availableRounds={availableRounds}
					selectedRound={selectedRound}
					roundMode={roundMode}
					searchQuery={searchQuery}
					searchMatchCount={searchMatchCount}
					searchHintId={searchHintId}
					desktopSearchInputRef={desktopSearchInputRef}
					showIntegratedAgents={showIntegratedAgents}
					activeAgents={activeAgents}
					agentMap={agentMap}
					hiddenAgents={hiddenAgents}
					onCloseMobileFilters={handleCloseMobileFilters}
					onToggleRelationship={toggleRelationship}
					onToggleConnectedOnly={handleToggleConnectedOnly}
					onResetAllFilters={resetAllFilters}
					onSearchQueryChange={handleSearchQueryChange}
					onSearchKeyDown={handleSearchKeyDown}
					onClearSearch={handleClearSearch}
					onSelectAllRounds={handleSelectAllRounds}
					onToggleRound={handleToggleRound}
					onSetRoundMode={setRoundMode}
					onOpenAgent={onOpenAgent}
					onToggleAgent={onToggleAgent}
				/>

				{/* biome-ignore lint/a11y/useSemanticElements: canvas wrapper uses region landmark without creating a document section */}
				<div
					role="region"
					aria-label="Knowledge graph"
					className="graph-observatory-stage relative min-h-0 flex-1 overflow-hidden"
				>
					<p
						className="sr-only"
						aria-live={searchFocusAnnouncement || !storeReplayMode ? "polite" : "off"}
						aria-atomic="true"
					>
						{searchFocusAnnouncement ??
							(searchMatchIds !== null
								? `Showing ${searchMatchIds.size} matching node${searchMatchIds.size !== 1 ? "s" : ""} for "${searchQuery.trim()}" out of ${visibleFindings.length} finding${visibleFindings.length !== 1 ? "s" : ""} and ${sigmaTheses.length} ${sigmaTheses.length === 1 ? "thesis" : "theses"}.`
								: `Showing ${visibleFindings.length} finding${visibleFindings.length !== 1 ? "s" : ""}, ${sigmaTheses.length} ${sigmaTheses.length === 1 ? "thesis" : "theses"}, and ${visibleConnections.length} connection${visibleConnections.length !== 1 ? "s" : ""}.`)}
					</p>
					<div ref={containerRef} className="absolute inset-0 bg-transparent" style={{ cursor: canvasCursor }} />
					<div aria-hidden="true" className="graph-observatory-vignette pointer-events-none absolute inset-0 z-[1]" />

					{webglError && (
						<div
							role="alert"
							className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 rounded-md bg-graph-bg/[0.96] px-6 text-center"
						>
							<div
								aria-hidden="true"
								className="flex h-10 w-10 items-center justify-center rounded-full border border-border-light bg-surface text-text-secondary"
							>
								!
							</div>
							<div className="max-w-sm space-y-1">
								<h2 className="text-[13px] font-semibold text-text-primary">Graph canvas unavailable</h2>
								<p className="text-[12px] leading-relaxed text-text-tertiary">
									Unable to initialize the WebGL graph renderer. Verify hardware acceleration is enabled or retry.
								</p>
								<p className="font-mono text-[10.5px] text-text-quaternary">{webglError}</p>
							</div>
							<button
								type="button"
								onClick={retryInit}
								className="min-h-[28px] pointer-coarse:min-h-11 cursor-pointer rounded-md border border-accent-strong/40 bg-accent-strong/10 px-3.5 py-1.5 text-[12px] font-medium text-accent transition-colors hover:bg-accent-strong/20"
							>
								Retry
							</button>
						</div>
					)}

					{activeFocusInfo && (
						<GraphFocusPill
							pillRef={focusPillRef}
							info={activeFocusInfo}
							isPersistentThesis={Boolean(selectedGraphThesisId)}
							canClearFocus={canClearFocus}
							onCenterFocus={handleCenterFocus}
							onRevealFocus={resetAllFilters}
							onInspectFocus={handleInspectFocus}
							onClearFocus={handleClearFocus}
						/>
					)}

					{visibleFindings.length === 0 && (
						<div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 px-4 text-center">
							<div className="flex items-center gap-2">
								{activeAgents.map((agent) => (
									<span
										key={agent}
										className="inline-block h-2 w-2 rounded-full opacity-50"
										style={{ backgroundColor: getAgentColor(agent, agentMap, theme) }}
									/>
								))}
							</div>
							<span className="text-[13px] text-text-tertiary">
								{hasActiveFilters ? "No findings match the active filters" : "No connected findings yet"}
							</span>
							{hasActiveFilters && (
								<button
									type="button"
									onClick={resetAllFilters}
									className="pointer-events-auto min-h-[28px] pointer-coarse:min-h-11 cursor-pointer rounded-md border border-control-border bg-surface px-3 py-1 text-[11px] font-medium text-text-secondary transition-colors hover:text-text-primary"
								>
									Reset filters
								</button>
							)}
						</div>
					)}

					{visibleFindings.length > 0 && searchMatchIds !== null && searchMatchIds.size === 0 && (
						<div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center px-4">
							<div className="hud-frosted pointer-events-auto animate-fade-in flex flex-wrap items-center justify-center gap-2.5 rounded-lg border px-3.5 py-2 text-[12px] text-text-secondary">
								<span>
									No nodes match{" "}
									<span className="font-medium text-text-primary">&ldquo;{searchQuery.trim()}&rdquo;</span>
								</span>
								<button
									type="button"
									onClick={handleClearSearch}
									className="min-h-[28px] pointer-coarse:min-h-11 cursor-pointer rounded-md border border-control-border bg-surface px-2.5 py-1 text-[11px] font-medium text-text-primary transition-colors hover:border-accent/40 hover:bg-surface-hover"
								>
									Clear search
								</button>
							</div>
						</div>
					)}

					<GraphZoomControls
						controlsRef={zoomControlsRef}
						legendId={legendId}
						legendOpen={legendOpen}
						legendButtonRef={legendButtonRef}
						onZoomIn={zoomIn}
						onZoomOut={zoomOut}
						onFitVisibleNodes={fitVisibleNodes}
						onToggleLegend={handleToggleLegend}
					/>

					{legendOpen && (
						<GraphVisualLegend
							theme={theme}
							legendId={legendId}
							legendRef={legendRef}
							legendCloseButtonRef={legendCloseButtonRef}
							onClose={handleCloseLegend}
						/>
					)}

					{tooltipData && (
						<NodeTooltip
							data={tooltipData}
							agentMap={agentMap}
							findings={findings}
							findingIndexMap={findingIndexMap}
							theme={theme}
						/>
					)}
					{!tooltipData && edgeTooltipData && (
						<EdgeTooltip
							data={edgeTooltipData}
							agentMap={agentMap}
							findings={findings}
							findingIndexMap={findingIndexMap}
							theme={theme}
						/>
					)}
				</div>
			</div>
		</div>
	);
});
