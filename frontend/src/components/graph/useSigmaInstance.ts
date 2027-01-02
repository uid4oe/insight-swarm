import type Graph from "graphology";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Sigma from "sigma";
import type { CameraState, MouseCoords } from "sigma/types";
import { prefersReducedMotion } from "../../lib/dom";
import type { Theme } from "../../lib/theme";
import type { AgentId, Connection, ConnectionRelationship, Finding, InvestmentThesis } from "../../lib/types";
import { NodeBorderedCircleProgram } from "./circleNodeProgram";
import { NodeDiamondProgram } from "./diamondNodeProgram";
import {
	COMPACT_LABEL_SIZE,
	COMPACT_NODE_SCALE,
	COMPACT_STAGE_PADDING,
	computePinnedBBox,
	computeRadialThesisLayout,
	computeSafeFitCamera,
	DESKTOP_LABEL_SIZE,
	DESKTOP_STAGE_PADDING,
	getDefaultCameraRatioForWidth,
	getEffectiveBBox,
	ISOLATED_FINDING_FOCUS_RATIO,
	isCompactWidth,
	MAX_CAMERA_RATIO,
	MAX_FINDING_FOCUS_RATIO,
	MAX_FIT_RATIO,
	MAX_THESIS_FOCUS_RATIO,
	MIN_CAMERA_RATIO,
	MIN_FINDING_FOCUS_RATIO,
	MIN_FIT_RATIO,
	MIN_THESIS_FOCUS_RATIO,
	needsSigmaDisplayRefresh,
} from "./focusLayout";
import { buildGraph, type PositionMap } from "./graphBuilder";
import { mergeGraph, restyleGraphForTheme } from "./graphMerge";
import { getGraphThemePalette } from "./graphTheme";
import { createEdgeReducer, createNodeReducer } from "./highlightReducers";
import {
	type BadgeLayoutItem,
	type BadgePlacement,
	drawBadgePill,
	drawNodeNumberLabel,
	layoutBadges,
	measureCachedTextWidth,
	type NodeObstacle,
	type ScreenRect,
} from "./labelRenderer";

const FOCUS_NODE_DURATION_MS = 350;
const ZOOM_STEP_FACTOR = 1.5;

function getDefaultCameraRatio(container: HTMLDivElement | null): number {
	return getDefaultCameraRatioForWidth(container?.clientWidth ?? 0);
}

// Sigma v3 divides elapsed time by duration; duration: 0 produces 0/0 = NaN.
function moveCamera(sigma: Sigma, target: Partial<CameraState>, durationMs: number, immediate = false): void {
	const camera = sigma.getCamera();
	if (immediate || durationMs <= 0 || prefersReducedMotion()) {
		camera.setState(target);
		if (immediate) {
			sigma.refresh({ partialGraph: { nodes: [], edges: [] }, skipIndexation: true });
		}
		return;
	}
	void camera.animate(target, { duration: durationMs });
}

function stepZoom(sigma: Sigma, direction: "in" | "out", durationMs = 200): void {
	const camera = sigma.getCamera();
	if (prefersReducedMotion()) {
		const { ratio } = camera.getState();
		const nextRatio = camera.getBoundedRatio(direction === "in" ? ratio / ZOOM_STEP_FACTOR : ratio * ZOOM_STEP_FACTOR);
		camera.setState({ ratio: nextRatio });
		return;
	}
	if (direction === "in") {
		void camera.animatedZoom({ duration: durationMs });
	} else {
		void camera.animatedUnzoom({ duration: durationMs });
	}
}

function ensureSigmaDisplayProcessed(sigma: Sigma, container: HTMLDivElement | null): void {
	const sigmaInternal = sigma as Sigma & { needToProcess?: boolean };
	if (needsSigmaDisplayRefresh(sigmaInternal, container)) {
		sigma.refresh();
	}
}

function computeEvidenceFingerprint(evidenceSet: ReadonlySet<string>): string {
	return [...evidenceSet].sort().join(",");
}

function getScaleAtRatio1(sigma: Sigma): number {
	const unitCamera = { x: 0.5, y: 0.5, ratio: 1, angle: 0 };
	const p0 = sigma.framedGraphToViewport({ x: 0, y: 0 }, { cameraState: unitCamera });
	const p1 = sigma.framedGraphToViewport({ x: 1, y: 0 }, { cameraState: unitCamera });
	return Math.hypot(p1.x - p0.x, p1.y - p0.y);
}

interface MeasuredUiChrome {
	obstacles: ScreenRect[];
	focusPillBottom: number;
}

function measureUiChrome(
	container: HTMLDivElement | null,
	focusPillEl: HTMLDivElement | null | undefined,
	zoomControlsEl: HTMLDivElement | null | undefined,
): MeasuredUiChrome {
	const obstacles: ScreenRect[] = [];
	let focusPillBottom = 0;
	if (!container) return { obstacles, focusPillBottom };

	const containerRect = container.getBoundingClientRect();
	if (containerRect.width <= 0 || containerRect.height <= 0) {
		return { obstacles, focusPillBottom };
	}

	if (focusPillEl) {
		const r = focusPillEl.getBoundingClientRect();
		if (r.width > 0 && r.height > 0) {
			const rect: ScreenRect = {
				x: r.left - containerRect.left,
				y: r.top - containerRect.top,
				w: r.width,
				h: r.height,
			};
			obstacles.push(rect);
			focusPillBottom = Math.max(focusPillBottom, rect.y + rect.h);
		}
	}

	if (zoomControlsEl) {
		const r = zoomControlsEl.getBoundingClientRect();
		if (r.width > 0 && r.height > 0) {
			obstacles.push({
				x: r.left - containerRect.left,
				y: r.top - containerRect.top,
				w: r.width,
				h: r.height,
			});
		}
	}

	return { obstacles, focusPillBottom };
}

function computeNodesFitCamera(
	sigma: Sigma,
	nodeIds: Iterable<string>,
	container: HTMLDivElement | null,
	options: {
		hasFocusPill: boolean;
		hasTitleBadges: boolean;
		focusPillBottom?: number;
		minRatio?: number;
		maxRatio?: number;
		defaultRatio?: number;
	},
): Partial<CameraState> | null {
	if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) {
		return null;
	}

	ensureSigmaDisplayProcessed(sigma, container);

	let count = 0;
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	let maxRadius = 16;

	for (const node of nodeIds) {
		const display = sigma.getNodeDisplayData(node);
		if (!display || display.hidden || !Number.isFinite(display.x) || !Number.isFinite(display.y)) continue;
		count++;
		if (display.x < minX) minX = display.x;
		if (display.x > maxX) maxX = display.x;
		if (display.y < minY) minY = display.y;
		if (display.y > maxY) maxY = display.y;
		if (typeof display.size === "number" && Number.isFinite(display.size) && display.size > maxRadius) {
			maxRadius = display.size;
		}
	}

	if (count === 0) return null;

	return computeSafeFitCamera({
		minX,
		maxX,
		minY,
		maxY,
		maxRadius,
		viewportWidth: container.clientWidth,
		viewportHeight: container.clientHeight,
		scaleAtRatio1: getScaleAtRatio1(sigma),
		hasFocusPill: options.hasFocusPill,
		hasTitleBadges: options.hasTitleBadges,
		focusPillBottom: options.focusPillBottom,
		minRatio: options.minRatio,
		maxRatio: options.maxRatio,
		defaultRatio: options.defaultRatio,
	});
}

function computeVisibleFitCamera(
	sigma: Sigma,
	graph: Graph,
	container: HTMLDivElement | null,
	hasFocusPill: boolean,
	hasTitleBadges: boolean,
	focusPillBottom = 0,
): Partial<CameraState> {
	const defaultRatio = getDefaultCameraRatio(container);
	const restingView: Partial<CameraState> = { x: 0.5, y: 0.5, ratio: defaultRatio };
	if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) {
		return restingView;
	}

	ensureSigmaDisplayProcessed(sigma, container);

	let totalNodes = 0;
	let visibleCount = 0;
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	let maxRadius = 16;

	graph.forEachNode((node) => {
		totalNodes++;
		const display = sigma.getNodeDisplayData(node);
		if (!display || display.hidden || !Number.isFinite(display.x) || !Number.isFinite(display.y)) return;
		visibleCount++;
		if (display.x < minX) minX = display.x;
		if (display.x > maxX) maxX = display.x;
		if (display.y < minY) minY = display.y;
		if (display.y > maxY) maxY = display.y;
		if (typeof display.size === "number" && Number.isFinite(display.size) && display.size > maxRadius) {
			maxRadius = display.size;
		}
	});

	if (visibleCount === 0) {
		return restingView;
	}

	const spanX = maxX - minX;
	const spanY = maxY - minY;
	const allVisible = visibleCount === totalNodes;
	if (allVisible && !hasTitleBadges && (!sigma.getCustomBBox() || spanX >= 0.85 || spanY >= 0.85)) {
		return restingView;
	}

	return computeSafeFitCamera({
		minX,
		maxX,
		minY,
		maxY,
		maxRadius,
		viewportWidth: container.clientWidth,
		viewportHeight: container.clientHeight,
		scaleAtRatio1: getScaleAtRatio1(sigma),
		hasFocusPill,
		hasTitleBadges,
		focusPillBottom,
		minRatio: hasTitleBadges ? MIN_THESIS_FOCUS_RATIO : MIN_FIT_RATIO,
		maxRatio: MAX_FIT_RATIO,
		defaultRatio,
	});
}

function restoreSavedGraphPositions(
	graph: Graph,
	savedPositionsRef: React.MutableRefObject<Map<string, { x: number; y: number }> | null>,
): boolean {
	const saved = savedPositionsRef.current;
	if (!saved) return false;
	for (const [node, pos] of saved) {
		if (!graph.hasNode(node)) continue;
		const attrs = graph.getNodeAttributes(node);
		if (attrs.x !== pos.x || attrs.y !== pos.y || attrs.badgePlacement !== undefined) {
			graph.mergeNodeAttributes(node, { x: pos.x, y: pos.y, badgePlacement: undefined });
		}
	}
	graph.forEachNode((node, attrs) => {
		if (!saved.has(node) && attrs.badgePlacement !== undefined) {
			graph.mergeNodeAttributes(node, { badgePlacement: undefined });
		}
	});
	savedPositionsRef.current = null;
	return true;
}

function applyRadialThesisLayout(
	sigma: Sigma,
	graph: Graph,
	thesisNodeId: string,
	evidenceSet: Set<string>,
	container: HTMLDivElement | null,
	savedPositionsRef: React.MutableRefObject<Map<string, { x: number; y: number }> | null>,
	focusPillBottom: number,
): { targetX: number; targetY: number; ratio: number } {
	if (!savedPositionsRef.current) {
		const saved = new Map<string, { x: number; y: number }>();
		graph.forEachNode((node, attrs) => {
			saved.set(node, { x: attrs.x, y: attrs.y });
		});
		savedPositionsRef.current = saved;
	} else {
		for (const [node, pos] of savedPositionsRef.current) {
			if (!graph.hasNode(node)) continue;
			const attrs = graph.getNodeAttributes(node);
			if (attrs.x !== pos.x || attrs.y !== pos.y || attrs.badgePlacement !== undefined) {
				graph.mergeNodeAttributes(node, { x: pos.x, y: pos.y, badgePlacement: undefined });
			}
		}
	}

	const baseBBox = getEffectiveBBox(sigma, graph);
	const evidenceArr = [...evidenceSet].filter((id) => graph.hasNode(id));
	const radial = computeRadialThesisLayout(baseBBox, evidenceArr);

	graph.mergeNodeAttributes(thesisNodeId, radial.thesisPlacement);
	for (const placement of radial.evidencePlacements) {
		graph.mergeNodeAttributes(placement.id, {
			x: placement.x,
			y: placement.y,
			badgePlacement: placement.badgePlacement,
		});
	}

	sigma.refresh();

	const clusterIds = [thesisNodeId, ...evidenceArr];
	const fitted = computeNodesFitCamera(sigma, clusterIds, container, {
		hasFocusPill: true,
		hasTitleBadges: true,
		focusPillBottom,
		minRatio: MIN_THESIS_FOCUS_RATIO,
		maxRatio: MAX_THESIS_FOCUS_RATIO,
		defaultRatio: 0.85,
	});
	if (fitted && typeof fitted.x === "number" && typeof fitted.y === "number" && typeof fitted.ratio === "number") {
		return { targetX: fitted.x, targetY: fitted.y, ratio: fitted.ratio };
	}

	const centerDisplay = sigma.getNodeDisplayData(thesisNodeId);
	const postBBox = getEffectiveBBox(sigma, graph);
	const postSpan = Math.max(postBBox.x[1] - postBBox.x[0], postBBox.y[1] - postBBox.y[0]) || 1;
	const postMidX = (postBBox.x[0] + postBBox.x[1]) / 2;
	const postMidY = (postBBox.y[0] + postBBox.y[1]) / 2;
	const targetX =
		centerDisplay && Number.isFinite(centerDisplay.x) ? centerDisplay.x : 0.5 + (radial.centerX - postMidX) / postSpan;
	const targetY =
		centerDisplay && Number.isFinite(centerDisplay.y) ? centerDisplay.y : 0.5 + (radial.centerY - postMidY) / postSpan;
	const fallbackRatio =
		evidenceArr.length > 0
			? Math.min(MAX_THESIS_FOCUS_RATIO, Math.max(MIN_THESIS_FOCUS_RATIO, (radial.ringRadius * 2) / postSpan / 0.6))
			: 0.85;

	return { targetX, targetY, ratio: fallbackRatio };
}

function parseBadgePlacement(value: unknown): BadgePlacement | undefined {
	return value === "above" || value === "below" || value === "left" || value === "right" ? value : undefined;
}

export interface TooltipData {
	x: number;
	y: number;
	radius?: number;
	nodeType: "finding" | "thesis";
	title: string;
	agent?: AgentId;
	confidence: number;
	category?: string;
	emergence?: number;
	evidenceCount?: number;
	voteCount?: number;
	status?: string;
	neighborCount: number;
	refCount?: number;
	round?: number;
	description?: string;
	tags?: string[];
	supportVotes?: number;
	challengeVotes?: number;
	evidenceAgentIds?: string[];
}

export interface EdgeTooltipData {
	x: number;
	y: number;
	relationship?: ConnectionRelationship;
	relevance?: string;
	strength?: number;
	createdBy?: AgentId;
	round?: number;
	reasoning?: string;
	isCrossAgent: boolean;
	isEvidenceEdge: boolean;
	fromTitle: string;
	toTitle: string;
	fromAgent?: AgentId;
	toAgent?: AgentId;
	fromLabel?: string;
	toLabel?: string;
	pinned?: boolean;
}

interface UseSigmaParams {
	containerRef: React.RefObject<HTMLDivElement | null>;
	focusPillRef?: React.RefObject<HTMLDivElement | null>;
	zoomControlsRef?: React.RefObject<HTMLDivElement | null>;
	visibleFindings: Finding[];
	connections: Connection[];
	theses: InvestmentThesis[];
	agentColorFn: (agentId: string) => string;
	neighbors: Map<string, Set<string>>;
	thesisEvidenceSets: Map<string, Set<string>>;
	fingerprintStr: string;
	findingIndexMap?: Map<string, number>;
	thesisIndexMap?: Map<string, number>;
	onOpenThesis: (thesisId: string) => void;
	onOpenFinding: (findingId: string) => void;
	externalHighlight?: string | null;
	persistentHighlight?: boolean;
	searchMatchIds?: Set<string> | null;
	pinnedPositions?: PositionMap;
	theme?: Theme;
}

export function useSigmaInstance({
	containerRef,
	focusPillRef,
	zoomControlsRef,
	visibleFindings,
	connections,
	theses,
	agentColorFn,
	neighbors,
	thesisEvidenceSets,
	fingerprintStr,
	findingIndexMap,
	thesisIndexMap,
	onOpenThesis,
	onOpenFinding,
	externalHighlight,
	persistentHighlight = false,
	searchMatchIds = null,
	pinnedPositions,
	theme = "dark",
}: UseSigmaParams) {
	const sigmaRef = useRef<Sigma | null>(null);
	const graphRef = useRef<Graph | null>(null);
	const prevDataRef = useRef<string | null>(null);
	const resizeObserverRef = useRef<ResizeObserver | null>(null);
	const resizeRafRef = useRef<number | null>(null);
	const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const lastDprRef = useRef<number>(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
	const lastSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
	const dprCleanupRef = useRef<(() => void) | null>(null);
	const reducedMotionCleanupRef = useRef<(() => void) | null>(null);
	const webglCleanupRef = useRef<(() => void) | null>(null);
	const afterRenderCleanupRef = useRef<(() => void) | null>(null);
	const savedPositionsRef = useRef<Map<string, { x: number; y: number }> | null>(null);
	const radialCameraRef = useRef<{ nodeId: string; targetX: number; targetY: number; ratio: number } | null>(null);
	const appliedRadialKeyRef = useRef<string | null>(null);
	const prevPersistentRef = useRef(false);
	const cachedPositionsRef = useRef<PositionMap>(new Map());
	const pendingFocusRef = useRef<string | null>(null);
	const cameraListenerRef = useRef<(() => void) | null>(null);
	const pinnedEdgeRef = useRef<string | null>(null);
	const uiChromeRef = useRef<MeasuredUiChrome>({ obstacles: [], focusPillBottom: 0 });

	const onOpenThesisRef = useRef(onOpenThesis);
	onOpenThesisRef.current = onOpenThesis;
	const onOpenFindingRef = useRef(onOpenFinding);
	onOpenFindingRef.current = onOpenFinding;

	const [hoveredNode, setHoveredNode] = useState<string | null>(null);
	const [hoveredEdge, setHoveredEdge] = useState<string | null>(null);
	const [tooltipData, setTooltipData] = useState<TooltipData | null>(null);
	const [edgeTooltipData, setEdgeTooltipData] = useState<EdgeTooltipData | null>(null);
	const [sigmaReady, setSigmaReady] = useState(0);
	const [webglError, setWebglError] = useState<string | null>(null);
	const [retryNonce, setRetryNonce] = useState(0);
	const [isCompactViewport, setIsCompactViewport] = useState(false);
	const hoveredNodeRef = useRef<string | null>(null);
	hoveredNodeRef.current = hoveredNode;
	const hoveredEdgeRef = useRef<string | null>(null);
	hoveredEdgeRef.current = hoveredEdge;
	const themeRef = useRef<Theme>(theme);
	themeRef.current = theme;

	const refreshUiChrome = useCallback(() => {
		const measured = measureUiChrome(containerRef.current, focusPillRef?.current, zoomControlsRef?.current);
		uiChromeRef.current = measured;
		return measured;
	}, [containerRef, focusPillRef, zoomControlsRef]);

	const latestFocusRef = useRef({
		externalHighlight,
		persistentHighlight,
		thesisEvidenceSets,
		searchMatchIds,
	});
	latestFocusRef.current = {
		externalHighlight,
		persistentHighlight,
		thesisEvidenceSets,
		searchMatchIds,
	};
	const focusedThesisRef = useRef<string | null>(null);
	focusedThesisRef.current =
		persistentHighlight && externalHighlight && thesisEvidenceSets.has(externalHighlight) ? externalHighlight : null;

	const latestDataRef = useRef({
		visibleFindings,
		connections,
		theses,
		agentColorFn,
		neighbors,
		fingerprintStr,
		findingIndexMap,
		thesisIndexMap,
		pinnedPositions,
		theme,
	});
	latestDataRef.current = {
		visibleFindings,
		connections,
		theses,
		agentColorFn,
		neighbors,
		fingerprintStr,
		findingIndexMap,
		thesisIndexMap,
		pinnedPositions,
		theme,
	};

	const focusedEvidenceKey = useMemo(() => {
		if (!persistentHighlight || !externalHighlight) return null;
		const evidenceSet = thesisEvidenceSets.get(externalHighlight);
		if (!evidenceSet) return null;
		return computeEvidenceFingerprint(evidenceSet);
	}, [persistentHighlight, externalHighlight, thesisEvidenceSets]);

	const hasData = visibleFindings.length > 0 || theses.length > 0;

	const computeFindingCamera = useCallback(
		(sigma: Sigma, graph: Graph, nodeId: string): Partial<CameraState> | null => {
			const container = containerRef.current;
			const chrome = refreshUiChrome();
			const neighborSet = latestDataRef.current.neighbors.get(nodeId);
			const clusterIds = [nodeId];
			if (neighborSet) {
				for (const nb of neighborSet) {
					if (graph.hasNode(nb)) clusterIds.push(nb);
				}
			}
			const hasVisibleNeighbors = clusterIds.length > 1;
			return computeNodesFitCamera(sigma, clusterIds, container, {
				hasFocusPill: true,
				hasTitleBadges: false,
				focusPillBottom: chrome.focusPillBottom,
				minRatio: hasVisibleNeighbors ? MIN_FINDING_FOCUS_RATIO : ISOLATED_FINDING_FOCUS_RATIO,
				maxRatio: MAX_FINDING_FOCUS_RATIO,
				defaultRatio: ISOLATED_FINDING_FOCUS_RATIO,
			});
		},
		[containerRef, refreshUiChrome],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: retryNonce intentionally retriggers initialization after WebGL recovery
	useEffect(() => {
		const container = containerRef.current;
		if (!container || sigmaRef.current || !hasData || webglError) return;

		let cancelled = false;
		let initRaf: number | null = null;
		let revealRaf: number | null = null;
		let waitObserver: ResizeObserver | null = null;

		function init() {
			if (cancelled || !container || sigmaRef.current) return;
			if (container.clientHeight === 0 || container.clientWidth === 0) {
				if (!waitObserver) {
					waitObserver = new ResizeObserver(() => {
						if (container.clientWidth > 0 && container.clientHeight > 0) {
							waitObserver?.disconnect();
							waitObserver = null;
							init();
						}
					});
					waitObserver.observe(container);
				}
				return;
			}

			container.style.visibility = "hidden";

			const d = latestDataRef.current;
			const compactAtInit = isCompactWidth(container.clientWidth);
			setIsCompactViewport(compactAtInit);

			let sigma: Sigma;
			const graph = buildGraph(
				d.visibleFindings,
				d.connections,
				d.theses,
				d.agentColorFn,
				d.pinnedPositions,
				d.findingIndexMap,
				d.thesisIndexMap,
				d.theme,
			);
			graphRef.current = graph;

			if (!d.pinnedPositions) {
				cachedPositionsRef.current = new Map();
				graph.forEachNode((id, attrs) => {
					cachedPositionsRef.current.set(id, { x: attrs.x, y: attrs.y });
				});
			}

			const captorMs = prefersReducedMotion() ? 1 : 200;
			const initPalette = getGraphThemePalette(d.theme);

			try {
				sigma = new Sigma(graph, container, {
					allowInvalidContainer: true,
					enableEdgeEvents: true,
					nodeProgramClasses: {
						circle: NodeBorderedCircleProgram,
						diamond: NodeDiamondProgram,
					},
					defaultNodeColor: initPalette.defaultNode,
					defaultNodeType: "circle",
					defaultEdgeColor: initPalette.defaultEdge,
					defaultEdgeType: "arrow",
					labelFont: '"Geist Mono", "SF Mono", Menlo, monospace',
					labelSize: compactAtInit ? COMPACT_LABEL_SIZE : DESKTOP_LABEL_SIZE,
					labelWeight: "500",
					labelColor: { color: initPalette.nodeLabel.fill },
					labelDensity: 100,
					labelGridCellSize: 10,
					labelRenderedSizeThreshold: 0,
					renderLabels: true,
					renderEdgeLabels: false,
					stagePadding: compactAtInit ? COMPACT_STAGE_PADDING : DESKTOP_STAGE_PADDING,
					minCameraRatio: MIN_CAMERA_RATIO,
					maxCameraRatio: MAX_CAMERA_RATIO,
					zoomDuration: captorMs,
					doubleClickZoomingDuration: captorMs,
					inertiaDuration: captorMs,
					minEdgeThickness: 1.15,
					zIndex: true,
					defaultDrawNodeLabel: (context, data, settings) =>
						drawNodeNumberLabel(context, data, { ...settings, theme: themeRef.current }),
					defaultDrawNodeHover: () => {},
					nodeReducer: (_node, data) => data,
					edgeReducer: (_edge, data) => data,
				});
			} catch (err) {
				container.replaceChildren();
				container.style.visibility = "";
				graphRef.current = null;
				const message =
					err instanceof Error && err.message.trim() ? err.message : "WebGL graphics context could not be initialized.";
				setWebglError(message);
				return;
			}

			lastDprRef.current = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
			lastSizeRef.current = { width: container.clientWidth, height: container.clientHeight };

			const pinnedBBox = computePinnedBBox(d.pinnedPositions);
			if (pinnedBBox) {
				sigma.setCustomBBox(pinnedBBox);
			}

			const handleAfterRender = () => {
				const activeGraph = graphRef.current;
				if (!activeGraph || activeGraph.order === 0) return;

				let hasAnyBadge = false;
				activeGraph.forEachNode((node) => {
					if (hasAnyBadge) return;
					const display = sigma.getNodeDisplayData(node) as
						| (Record<string, unknown> & { hidden?: boolean; showTitleBadge?: boolean; fullTitle?: unknown })
						| undefined;
					if (
						display &&
						!display.hidden &&
						display.showTitleBadge &&
						typeof display.fullTitle === "string" &&
						display.fullTitle.trim().length > 0
					) {
						hasAnyBadge = true;
					}
				});
				if (!hasAnyBadge) return;

				const labelsCanvas = sigma.getCanvases().labels;
				const ctx = labelsCanvas?.getContext("2d");
				if (!ctx) return;

				const dims = sigma.getDimensions();
				if (dims.width <= 0 || dims.height <= 0) return;

				const obstacles: NodeObstacle[] = [];
				const badgeItems: BadgeLayoutItem[] = [];

				activeGraph.forEachNode((node) => {
					const display = sigma.getNodeDisplayData(node) as
						| (Record<string, unknown> & {
								x: number;
								y: number;
								size: number;
								hidden?: boolean;
								showTitleBadge?: boolean;
								fullTitle?: unknown;
								badgePlacement?: unknown;
								nodeType?: unknown;
								zIndex?: unknown;
								confidence?: unknown;
						  })
						| undefined;
					if (!display || display.hidden || !Number.isFinite(display.x) || !Number.isFinite(display.y)) return;

					const vp = sigma.framedGraphToViewport(display);
					const radius = sigma.scaleSize(typeof display.size === "number" ? display.size : 12);
					if (!Number.isFinite(vp.x) || !Number.isFinite(vp.y) || !Number.isFinite(radius)) return;

					const obstaclePad = 12;
					const inObstacleBounds =
						vp.x + radius + obstaclePad >= 0 &&
						vp.x - radius - obstaclePad <= dims.width &&
						vp.y + radius + obstaclePad >= 0 &&
						vp.y - radius - obstaclePad <= dims.height;

					if (
						inObstacleBounds &&
						(display.showTitleBadge || (typeof display.label === "string" && display.label.length > 0))
					) {
						obstacles.push({ id: node, x: vp.x, y: vp.y, radius });
					}

					const inViewport =
						vp.x + radius >= 0 && vp.x - radius <= dims.width && vp.y + radius >= 0 && vp.y - radius <= dims.height;

					if (
						inViewport &&
						display.showTitleBadge &&
						typeof display.fullTitle === "string" &&
						display.fullTitle.trim().length > 0
					) {
						const zIndex = typeof display.zIndex === "number" ? display.zIndex : 0;
						const isThesis = display.nodeType === "thesis";
						const confidence = typeof display.confidence === "number" ? display.confidence : 0;
						badgeItems.push({
							id: node,
							x: vp.x,
							y: vp.y,
							radius,
							fullTitle: display.fullTitle,
							preferredPlacement: parseBadgePlacement(display.badgePlacement),
							priority: zIndex * 10 + (isThesis ? 2 : 0) + confidence,
						});
					}
				});

				if (badgeItems.length === 0) return;

				const baseLabelSize = sigma.getSetting("labelSize");
				const placed = layoutBadges(badgeItems, obstacles, {
					labelSize: typeof baseLabelSize === "number" ? baseLabelSize : DESKTOP_LABEL_SIZE,
					viewportWidth: dims.width,
					viewportHeight: dims.height,
					uiObstacles: uiChromeRef.current.obstacles,
					measureTextWidth: (text, font) => measureCachedTextWidth(ctx, text, font),
				});

				for (const badge of placed) {
					drawBadgePill(
						ctx,
						badge,
						badge.needsStem
							? { anchorX: badge.anchorX, anchorY: badge.anchorY, anchorRadius: badge.anchorRadius }
							: undefined,
						themeRef.current,
					);
				}
			};
			sigma.on("afterRender", handleAfterRender);
			afterRenderCleanupRef.current = () => {
				sigma.off("afterRender", handleAfterRender);
			};

			refreshUiChrome();
			sigma.getCamera().setState({ ratio: getDefaultCameraRatio(container), x: 0.5, y: 0.5 });
			sigma.refresh();

			const handleCameraUpdated = () => {
				pinnedEdgeRef.current = null;
				setHoveredEdge((prev) => (prev ? null : prev));
				setTooltipData((prev) => (prev ? null : prev));
				setEdgeTooltipData((prev) => (prev ? null : prev));
			};
			sigma.getCamera().on("updated", handleCameraUpdated);
			cameraListenerRef.current = handleCameraUpdated;

			revealRaf = requestAnimationFrame(() => {
				container.style.visibility = "";
			});

			const syncViewport = () => {
				const activeSigma = sigmaRef.current;
				const activeGraph = graphRef.current;
				if (!activeSigma || !activeGraph) return;
				if (container.clientWidth === 0 || container.clientHeight === 0) {
					// Reset tracked dimensions so revealing a previously hidden tab triggers a full resync.
					lastSizeRef.current = { width: 0, height: 0 };
					return;
				}

				const nextWidth = container.clientWidth;
				const nextHeight = container.clientHeight;
				const nextDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
				const dprChanged = nextDpr !== lastDprRef.current;
				const sigmaDims = activeSigma.getDimensions();
				const sizeChanged =
					nextWidth !== lastSizeRef.current.width ||
					nextHeight !== lastSizeRef.current.height ||
					sigmaDims.width !== container.offsetWidth ||
					sigmaDims.height !== container.offsetHeight;
				const hasPendingFocus = pendingFocusRef.current !== null;
				if (!dprChanged && !sizeChanged && !hasPendingFocus) return;

				if (dprChanged || sizeChanged) {
					lastDprRef.current = nextDpr;
					lastSizeRef.current = { width: nextWidth, height: nextHeight };
					radialCameraRef.current = null;

					const compact = isCompactWidth(nextWidth);
					setIsCompactViewport((prev) => (prev === compact ? prev : compact));
					const targetPadding = compact ? COMPACT_STAGE_PADDING : DESKTOP_STAGE_PADDING;
					const targetLabelSize = compact ? COMPACT_LABEL_SIZE : DESKTOP_LABEL_SIZE;
					if (
						activeSigma.getSetting("stagePadding") !== targetPadding ||
						activeSigma.getSetting("labelSize") !== targetLabelSize
					) {
						activeSigma.setSettings({
							stagePadding: targetPadding,
							labelSize: targetLabelSize,
						});
					}

					const chrome = refreshUiChrome();
					activeSigma.resize(dprChanged);
					activeSigma.refresh();

					const activeThesis = focusedThesisRef.current;
					if (activeThesis && activeGraph.hasNode(activeThesis)) {
						pendingFocusRef.current = null;
						const evSet = latestFocusRef.current.thesisEvidenceSets.get(activeThesis);
						if (evSet) {
							const radialCamera = applyRadialThesisLayout(
								activeSigma,
								activeGraph,
								activeThesis,
								evSet,
								container,
								savedPositionsRef,
								chrome.focusPillBottom,
							);
							appliedRadialKeyRef.current = `${activeThesis}|${computeEvidenceFingerprint(evSet)}|${prevDataRef.current ?? ""}`;
							radialCameraRef.current = { nodeId: activeThesis, ...radialCamera };
							moveCamera(
								activeSigma,
								{ x: radialCamera.targetX, y: radialCamera.targetY, ratio: radialCamera.ratio },
								200,
							);
						}
						return;
					}
				}

				if (pendingFocusRef.current) {
					const pendingId = pendingFocusRef.current;
					pendingFocusRef.current = null;
					if (pendingId !== focusedThesisRef.current && activeGraph.hasNode(pendingId)) {
						const cameraTarget = computeFindingCamera(activeSigma, activeGraph, pendingId);
						if (cameraTarget) {
							moveCamera(activeSigma, cameraTarget, FOCUS_NODE_DURATION_MS);
						}
					}
				}
			};

			const scheduleViewportSync = () => {
				if (resizeRafRef.current !== null) cancelAnimationFrame(resizeRafRef.current);
				resizeRafRef.current = requestAnimationFrame(() => {
					resizeRafRef.current = null;
					syncViewport();
				});
				if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
				resizeTimerRef.current = setTimeout(() => {
					resizeTimerRef.current = null;
					const activeSigma = sigmaRef.current;
					const sigmaDims = activeSigma?.getDimensions();
					const nextDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
					const dprChanged = nextDpr !== lastDprRef.current;
					const sizeChanged =
						container.clientWidth !== lastSizeRef.current.width ||
						container.clientHeight !== lastSizeRef.current.height ||
						(sigmaDims !== undefined &&
							container.offsetWidth > 0 &&
							container.offsetHeight > 0 &&
							(sigmaDims.width !== container.offsetWidth || sigmaDims.height !== container.offsetHeight));
					if (dprChanged || sizeChanged || pendingFocusRef.current !== null) {
						syncViewport();
					}
				}, 120);
			};

			resizeObserverRef.current?.disconnect();
			const resizeObserver = new ResizeObserver(() => {
				scheduleViewportSync();
			});
			resizeObserver.observe(container);
			resizeObserverRef.current = resizeObserver;

			dprCleanupRef.current?.();
			dprCleanupRef.current = null;
			if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
				let activeMql: MediaQueryList | null = null;
				const handleDprChange = () => {
					watchDpr();
					scheduleViewportSync();
				};
				const watchDpr = () => {
					if (activeMql) {
						activeMql.removeEventListener("change", handleDprChange);
					}
					const dpr = window.devicePixelRatio || 1;
					activeMql = window.matchMedia(`(resolution: ${dpr}dppx)`);
					activeMql.addEventListener("change", handleDprChange);
				};
				watchDpr();
				dprCleanupRef.current = () => {
					activeMql?.removeEventListener("change", handleDprChange);
					activeMql = null;
				};
			}

			reducedMotionCleanupRef.current?.();
			reducedMotionCleanupRef.current = null;
			if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
				const reducedMotionMql = window.matchMedia("(prefers-reduced-motion: reduce)");
				const handleReducedMotionChange = (e: MediaQueryListEvent) => {
					const activeSigma = sigmaRef.current;
					if (!activeSigma) return;
					const nextCaptorMs = e.matches ? 1 : 200;
					activeSigma.setSettings({
						zoomDuration: nextCaptorMs,
						doubleClickZoomingDuration: nextCaptorMs,
						inertiaDuration: nextCaptorMs,
					});
				};
				reducedMotionMql.addEventListener("change", handleReducedMotionChange);
				reducedMotionCleanupRef.current = () => {
					reducedMotionMql.removeEventListener("change", handleReducedMotionChange);
				};
			}

			webglCleanupRef.current?.();
			const canvases = sigma.getCanvases();
			const webglCanvases = (["nodes", "edges", "hoverNodes"] as const)
				.map((key) => canvases[key])
				.filter((c): c is HTMLCanvasElement => Boolean(c));
			let contextRecoveryTriggered = false;
			const handleContextLost = (e: Event) => {
				e.preventDefault();
			};
			const handleContextRestored = () => {
				if (contextRecoveryTriggered || sigmaRef.current !== sigma) return;
				contextRecoveryTriggered = true;
				if (resizeRafRef.current !== null) {
					cancelAnimationFrame(resizeRafRef.current);
					resizeRafRef.current = null;
				}
				if (resizeTimerRef.current) {
					clearTimeout(resizeTimerRef.current);
					resizeTimerRef.current = null;
				}
				resizeObserverRef.current?.disconnect();
				resizeObserverRef.current = null;
				dprCleanupRef.current?.();
				dprCleanupRef.current = null;
				reducedMotionCleanupRef.current?.();
				reducedMotionCleanupRef.current = null;
				webglCleanupRef.current?.();
				webglCleanupRef.current = null;
				afterRenderCleanupRef.current?.();
				afterRenderCleanupRef.current = null;
				if (graphRef.current) {
					restoreSavedGraphPositions(graphRef.current, savedPositionsRef);
				} else {
					savedPositionsRef.current = null;
				}
				radialCameraRef.current = null;
				appliedRadialKeyRef.current = null;
				pinnedEdgeRef.current = null;
				setHoveredNode(null);
				setTooltipData(null);
				setHoveredEdge(null);
				setEdgeTooltipData(null);
				prevPersistentRef.current = false;
				if (cameraListenerRef.current) {
					sigma.getCamera().off("updated", cameraListenerRef.current);
					cameraListenerRef.current = null;
				}
				sigma.kill();
				sigmaRef.current = null;
				graphRef.current = null;
				prevDataRef.current = null;
				container.replaceChildren();
				setRetryNonce((n) => n + 1);
			};
			for (const canvas of webglCanvases) {
				canvas.addEventListener("webglcontextlost", handleContextLost);
				canvas.addEventListener("webglcontextrestored", handleContextRestored);
			}
			webglCleanupRef.current = () => {
				for (const canvas of webglCanvases) {
					canvas.removeEventListener("webglcontextlost", handleContextLost);
					canvas.removeEventListener("webglcontextrestored", handleContextRestored);
				}
			};

			// Hide Sigma's built-in hover shape layers so they do not occlude centered node labels.
			// biome-ignore lint/suspicious/noExplicitAny: accessing internal sigma layers
			const sigmaAny = sigma as any;
			if (sigmaAny.webGLContexts?.hoverNodes?.canvas) {
				sigmaAny.webGLContexts.hoverNodes.canvas.style.display = "none";
			}
			if (sigmaAny.canvasContexts?.hovers?.canvas) {
				sigmaAny.canvasContexts.hovers.canvas.style.display = "none";
			}

			const buildEdgeTooltipData = (edge: string, event: MouseCoords, pinned = false): EdgeTooltipData => {
				const attrs = graph.getEdgeAttributes(edge);
				const sourceId = graph.source(edge);
				const targetId = graph.target(edge);
				const fromAttrs = graph.getNodeAttributes(sourceId);
				const toAttrs = graph.getNodeAttributes(targetId);
				const containerRect = container.getBoundingClientRect();
				const isEvidenceEdge = Boolean(attrs.isEvidenceEdge);

				let reasoning = typeof attrs.reasoning === "string" ? attrs.reasoning : undefined;
				let createdBy = attrs.createdBy as AgentId | undefined;
				let round = typeof attrs.round === "number" ? attrs.round : undefined;
				let toAgent = toAttrs.agentId as AgentId | undefined;
				let isCrossAgent = Boolean(attrs.isCrossAgent);

				if (isEvidenceEdge && targetId.startsWith("thesis:")) {
					const thesisId = targetId.slice(7);
					const thesis = latestDataRef.current.theses.find((t) => t.id === thesisId);
					const evidenceItem = thesis?.evidence.find((e) => e.finding_id === sourceId);
					if (evidenceItem?.reasoning) reasoning = evidenceItem.reasoning;
					if (thesis?.created_by) {
						createdBy = thesis.created_by;
						toAgent = thesis.created_by;
						isCrossAgent = Boolean(fromAttrs.agentId && fromAttrs.agentId !== thesis.created_by);
					}
					if (round === undefined && typeof fromAttrs.round === "number") {
						round = fromAttrs.round;
					}
				}

				return {
					x: containerRect.left + event.x,
					y: containerRect.top + event.y,
					relationship: attrs.relationship as ConnectionRelationship | undefined,
					relevance: typeof attrs.relevance === "string" ? attrs.relevance : undefined,
					strength: typeof attrs.strength === "number" ? attrs.strength : undefined,
					createdBy,
					round,
					reasoning,
					isCrossAgent,
					isEvidenceEdge,
					fromTitle: fromAttrs.fullTitle || fromAttrs.label || "",
					toTitle: toAttrs.fullTitle || toAttrs.label || "",
					fromAgent: fromAttrs.agentId as AgentId | undefined,
					toAgent,
					fromLabel: typeof fromAttrs.label === "string" ? fromAttrs.label : undefined,
					toLabel: typeof toAttrs.label === "string" ? toAttrs.label : undefined,
					pinned,
				};
			};

			sigma.on("enterNode", ({ node }) => {
				const display = sigma.getNodeDisplayData(node);
				if (!graph.hasNode(node) || display?.hidden) return;
				pinnedEdgeRef.current = null;
				setHoveredEdge(null);
				setEdgeTooltipData(null);
				setHoveredNode(node);
				const attrs = graph.getNodeAttributes(node);
				const viewportPos = sigma.graphToViewport({ x: attrs.x, y: attrs.y });
				const containerRect = container.getBoundingClientRect();
				const displaySize = typeof display?.size === "number" ? display.size : (attrs.size ?? 14);
				const scaledRadius = sigma.scaleSize(displaySize);
				setTooltipData({
					x: containerRect.left + viewportPos.x,
					y: containerRect.top + viewportPos.y,
					radius: Number.isFinite(scaledRadius) ? scaledRadius : undefined,
					nodeType: attrs.nodeType as "finding" | "thesis",
					title: attrs.fullTitle || attrs.label || "",
					agent: attrs.agentId,
					confidence: attrs.confidence ?? 0,
					category: attrs.category,
					emergence: attrs.emergence,
					evidenceCount: attrs.evidenceCount,
					voteCount: attrs.voteCount,
					status: attrs.status,
					neighborCount: latestDataRef.current.neighbors.get(node)?.size ?? 0,
					refCount: attrs.refCount,
					round: attrs.round,
					description: attrs.description,
					tags: attrs.tags,
					supportVotes: attrs.supportVotes,
					challengeVotes: attrs.challengeVotes,
					evidenceAgentIds: attrs.evidenceAgentIds,
				});
			});
			sigma.on("leaveNode", () => {
				setHoveredNode(null);
				setTooltipData(null);
			});
			sigma.on("enterEdge", ({ edge, event }) => {
				if (!graph.hasEdge(edge) || sigma.getEdgeDisplayData(edge)?.hidden) return;
				if (pinnedEdgeRef.current !== null && pinnedEdgeRef.current !== edge) {
					pinnedEdgeRef.current = null;
				}
				setHoveredNode(null);
				setTooltipData(null);
				setHoveredEdge(edge);
				setEdgeTooltipData(buildEdgeTooltipData(edge, event, pinnedEdgeRef.current === edge));
			});
			sigma.on("leaveEdge", () => {
				if (pinnedEdgeRef.current !== null) return;
				setHoveredEdge(null);
				setEdgeTooltipData(null);
			});
			sigma.on("clickEdge", ({ edge, event }) => {
				if (!graph.hasEdge(edge) || sigma.getEdgeDisplayData(edge)?.hidden) return;
				setHoveredNode(null);
				setTooltipData(null);
				if (pinnedEdgeRef.current === edge) {
					pinnedEdgeRef.current = null;
					setHoveredEdge(null);
					setEdgeTooltipData(null);
					return;
				}
				pinnedEdgeRef.current = edge;
				setHoveredEdge(edge);
				setEdgeTooltipData(buildEdgeTooltipData(edge, event, true));
			});
			sigma.on("clickStage", () => {
				pinnedEdgeRef.current = null;
				setHoveredNode(null);
				setTooltipData(null);
				setHoveredEdge(null);
				setEdgeTooltipData(null);
			});
			sigma.on("clickNode", ({ node }) => {
				if (!graph.hasNode(node) || sigma.getNodeDisplayData(node)?.hidden) return;
				pinnedEdgeRef.current = null;
				setHoveredNode(null);
				setTooltipData(null);
				setHoveredEdge(null);
				setEdgeTooltipData(null);
				if (node.startsWith("thesis:")) {
					onOpenThesisRef.current(node.slice(7));
				} else {
					onOpenFindingRef.current(node);
				}
			});

			sigmaRef.current = sigma;
			prevDataRef.current = d.fingerprintStr;

			const pendingFocus = pendingFocusRef.current;
			pendingFocusRef.current = null;
			if (pendingFocus && pendingFocus !== focusedThesisRef.current && graph.hasNode(pendingFocus)) {
				const cameraTarget = computeFindingCamera(sigma, graph, pendingFocus);
				if (cameraTarget) {
					moveCamera(sigma, cameraTarget, FOCUS_NODE_DURATION_MS, container.style.visibility === "hidden");
				}
			}

			setSigmaReady((n) => n + 1);
		}

		initRaf = requestAnimationFrame(init);

		return () => {
			cancelled = true;
			if (initRaf !== null) cancelAnimationFrame(initRaf);
			if (revealRaf !== null) cancelAnimationFrame(revealRaf);
			waitObserver?.disconnect();
			waitObserver = null;
			container.style.visibility = "";
		};
	}, [hasData, containerRef, webglError, retryNonce, refreshUiChrome, computeFindingCamera]);

	useEffect(() => {
		return () => {
			if (resizeRafRef.current !== null) {
				cancelAnimationFrame(resizeRafRef.current);
				resizeRafRef.current = null;
			}
			if (resizeTimerRef.current) {
				clearTimeout(resizeTimerRef.current);
				resizeTimerRef.current = null;
			}
			resizeObserverRef.current?.disconnect();
			resizeObserverRef.current = null;
			dprCleanupRef.current?.();
			dprCleanupRef.current = null;
			reducedMotionCleanupRef.current?.();
			reducedMotionCleanupRef.current = null;
			webglCleanupRef.current?.();
			webglCleanupRef.current = null;
			afterRenderCleanupRef.current?.();
			afterRenderCleanupRef.current = null;
			if (graphRef.current) {
				restoreSavedGraphPositions(graphRef.current, savedPositionsRef);
			} else {
				savedPositionsRef.current = null;
			}
			cachedPositionsRef.current.clear();
			pendingFocusRef.current = null;
			radialCameraRef.current = null;
			appliedRadialKeyRef.current = null;
			pinnedEdgeRef.current = null;
			prevPersistentRef.current = false;
			if (sigmaRef.current) {
				if (cameraListenerRef.current) {
					sigmaRef.current.getCamera().off("updated", cameraListenerRef.current);
					cameraListenerRef.current = null;
				}
				sigmaRef.current.kill();
				sigmaRef.current = null;
				graphRef.current = null;
				prevDataRef.current = null;
			}
		};
	}, []);

	// Stage 1: Merge graph data changes after restoring any active radial ring positions.
	useEffect(() => {
		const sigma = sigmaRef.current;
		const graph = graphRef.current;
		if (!sigma || !graph || !prevDataRef.current) return;
		if (prevDataRef.current === fingerprintStr) return;

		const {
			visibleFindings: vf,
			connections: cn,
			theses: th,
			agentColorFn: acf,
			pinnedPositions: pinned,
			findingIndexMap: fIdx,
			thesisIndexMap: tIdx,
			theme: activeTheme,
		} = latestDataRef.current;

		restoreSavedGraphPositions(graph, savedPositionsRef);
		appliedRadialKeyRef.current = null;
		radialCameraRef.current = null;

		const effectivePinned = pinned ?? (cachedPositionsRef.current.size > 0 ? cachedPositionsRef.current : undefined);
		const { removed } = mergeGraph(graph, vf, cn, th, acf, effectivePinned, fIdx, tIdx, activeTheme);

		if (removed.length > 0 && hoveredNodeRef.current && removed.includes(hoveredNodeRef.current)) {
			setHoveredNode(null);
			setTooltipData(null);
		}
		if (hoveredEdgeRef.current && !graph.hasEdge(hoveredEdgeRef.current)) {
			pinnedEdgeRef.current = null;
			setHoveredEdge(null);
			setEdgeTooltipData(null);
		}

		if (!pinned) {
			graph.forEachNode((id, attrs) => {
				cachedPositionsRef.current.set(id, { x: attrs.x, y: attrs.y });
			});
		}

		prevDataRef.current = fingerprintStr;
		sigma.scheduleRefresh();
	}, [fingerprintStr]);

	// Stage 1b: Re-color existing nodes, edges, and Sigma chrome live on theme switch without resetting camera or radial layout.
	// Stage 2 installs updated reducers in the same commit, coalescing both updates into one rAF frame.
	// biome-ignore lint/correctness/useExhaustiveDependencies: sigmaReady ensures styling syncs if theme changed before init completed
	useEffect(() => {
		const sigma = sigmaRef.current;
		const graph = graphRef.current;
		if (!sigma || !graph) return;
		const palette = getGraphThemePalette(theme);
		restyleGraphForTheme(graph, agentColorFn, theme);
		sigma.setSettings({
			defaultNodeColor: palette.defaultNode,
			defaultEdgeColor: palette.defaultEdge,
			labelColor: { color: palette.nodeLabel.fill },
		});
	}, [theme, agentColorFn, sigmaReady]);

	// Stage 2: Install reducers against the merged graph before any radial layout or camera fit runs.
	// biome-ignore lint/correctness/useExhaustiveDependencies: sigmaReady and fingerprintStr keep reducers aligned with graph mutations
	useEffect(() => {
		const sigma = sigmaRef.current;
		const graph = graphRef.current;
		if (!sigma || !graph) return;

		refreshUiChrome();

		const effectiveExternal = externalHighlight && graph.hasNode(externalHighlight) ? externalHighlight : null;
		const isPersistent = persistentHighlight && !!effectiveExternal;
		const effectiveHover = isPersistent ? effectiveExternal : (hoveredNode ?? effectiveExternal ?? null);
		const innerHoverNode = isPersistent ? hoveredNode : null;

		const baseNodeReducer = createNodeReducer(
			effectiveHover,
			neighbors,
			thesisEvidenceSets,
			isPersistent,
			searchMatchIds,
			innerHoverNode,
			theme,
		);
		const nodeReducer = isCompactViewport
			? // biome-ignore lint/suspicious/noExplicitAny: sigma node attrs are untyped
				(node: string, data: any) => {
					const reduced = baseNodeReducer(node, data);
					if (typeof reduced.size === "number") {
						return { ...reduced, size: reduced.size * COMPACT_NODE_SCALE };
					}
					return reduced;
				}
			: baseNodeReducer;

		const baseEdgeReducer = createEdgeReducer(
			effectiveHover,
			graph,
			thesisEvidenceSets,
			searchMatchIds,
			innerHoverNode,
			theme,
		);
		const edgeReducer = hoveredEdge
			? // biome-ignore lint/suspicious/noExplicitAny: sigma edge attrs are untyped
				(edge: string, data: any) => {
					const reduced = baseEdgeReducer(edge, data);
					if (edge === hoveredEdge && !reduced.hidden) {
						return {
							...reduced,
							size: Math.max((reduced.size ?? 1.2) * 1.8, 2.8),
							zIndex: 4,
						};
					}
					return reduced;
				}
			: baseEdgeReducer;

		sigma.setSettings({ nodeReducer, edgeReducer });

		if (
			hoveredNodeRef.current &&
			(!graph.hasNode(hoveredNodeRef.current) || sigma.getNodeDisplayData(hoveredNodeRef.current)?.hidden)
		) {
			setHoveredNode(null);
			setTooltipData(null);
		}
		if (
			hoveredEdgeRef.current &&
			(!graph.hasEdge(hoveredEdgeRef.current) || sigma.getEdgeDisplayData(hoveredEdgeRef.current)?.hidden)
		) {
			pinnedEdgeRef.current = null;
			setHoveredEdge(null);
			setEdgeTooltipData(null);
		}
	}, [
		hoveredNode,
		hoveredEdge,
		externalHighlight,
		persistentHighlight,
		neighbors,
		thesisEvidenceSets,
		searchMatchIds,
		isCompactViewport,
		theme,
		sigmaReady,
		fingerprintStr,
		refreshUiChrome,
	]);

	// Stage 3: Apply or restore radial thesis layout and fit camera after reducers are installed.
	// biome-ignore lint/correctness/useExhaustiveDependencies: sigmaReady and fingerprintStr ensure radial framing stays synced after mount and data merges
	useEffect(() => {
		const sigma = sigmaRef.current;
		const graph = graphRef.current;
		if (!sigma || !graph) return;

		const container = containerRef.current;
		const chrome = refreshUiChrome();
		const wasPersistent = prevPersistentRef.current;
		const isPersistent = persistentHighlight && !!externalHighlight;
		prevPersistentRef.current = isPersistent;

		if (isPersistent && externalHighlight) {
			const evidenceSet = latestFocusRef.current.thesisEvidenceSets.get(externalHighlight);
			if (!evidenceSet || focusedEvidenceKey === null || !graph.hasNode(externalHighlight)) {
				appliedRadialKeyRef.current = null;
				radialCameraRef.current = null;
				if (restoreSavedGraphPositions(graph, savedPositionsRef)) {
					sigma.refresh();
				}
				if (wasPersistent) {
					moveCamera(
						sigma,
						computeVisibleFitCamera(
							sigma,
							graph,
							container,
							Boolean(externalHighlight),
							Boolean(latestFocusRef.current.searchMatchIds?.size),
							chrome.focusPillBottom,
						),
						350,
					);
				}
				prevPersistentRef.current = false;
				return;
			}

			const radialToken = `${externalHighlight}|${focusedEvidenceKey}|${prevDataRef.current ?? ""}`;
			if (appliedRadialKeyRef.current === radialToken) {
				return;
			}

			const radialCamera = applyRadialThesisLayout(
				sigma,
				graph,
				externalHighlight,
				evidenceSet,
				container,
				savedPositionsRef,
				chrome.focusPillBottom,
			);
			appliedRadialKeyRef.current = radialToken;
			radialCameraRef.current = { nodeId: externalHighlight, ...radialCamera };
			const immediate = container?.style.visibility === "hidden";
			moveCamera(
				sigma,
				{ x: radialCamera.targetX, y: radialCamera.targetY, ratio: radialCamera.ratio },
				350,
				immediate,
			);
		} else if (wasPersistent && !isPersistent) {
			appliedRadialKeyRef.current = null;
			radialCameraRef.current = null;
			if (restoreSavedGraphPositions(graph, savedPositionsRef)) {
				sigma.refresh();
			}
			moveCamera(
				sigma,
				computeVisibleFitCamera(
					sigma,
					graph,
					container,
					Boolean(externalHighlight),
					Boolean(latestFocusRef.current.searchMatchIds?.size),
					chrome.focusPillBottom,
				),
				350,
			);
		}
	}, [
		persistentHighlight,
		externalHighlight,
		focusedEvidenceKey,
		sigmaReady,
		fingerprintStr,
		containerRef,
		refreshUiChrome,
	]);

	const zoomIn = useCallback(() => {
		if (sigmaRef.current) stepZoom(sigmaRef.current, "in", 200);
	}, []);
	const zoomOut = useCallback(() => {
		if (sigmaRef.current) stepZoom(sigmaRef.current, "out", 200);
	}, []);
	const fitVisibleNodes = useCallback(() => {
		const sigma = sigmaRef.current;
		const graph = graphRef.current;
		if (!sigma || !graph) return;
		const chrome = refreshUiChrome();
		const {
			externalHighlight: activeExternal,
			persistentHighlight: isPersistentMode,
			searchMatchIds: activeSearch,
		} = latestFocusRef.current;
		const hasTitleBadges =
			Boolean(isPersistentMode && activeExternal && graph.hasNode(activeExternal)) || Boolean(activeSearch?.size);
		moveCamera(
			sigma,
			computeVisibleFitCamera(
				sigma,
				graph,
				containerRef.current,
				Boolean(activeExternal),
				hasTitleBadges,
				chrome.focusPillBottom,
			),
			300,
		);
	}, [containerRef, refreshUiChrome]);
	const retryInit = useCallback(() => {
		setWebglError(null);
		setRetryNonce((n) => n + 1);
	}, []);
	const cancelPendingFocus = useCallback(() => {
		pendingFocusRef.current = null;
	}, []);
	const clearPinnedEdge = useCallback(() => {
		if (pinnedEdgeRef.current === null && hoveredEdgeRef.current === null) return;
		pinnedEdgeRef.current = null;
		setHoveredEdge(null);
		setEdgeTooltipData(null);
		sigmaRef.current?.scheduleRefresh();
	}, []);
	const focusNode = useCallback(
		(nodeId: string) => {
			const {
				externalHighlight: activeExternal,
				persistentHighlight: isPersistentMode,
				thesisEvidenceSets: evSets,
			} = latestFocusRef.current;
			const isPersistentThesis = isPersistentMode && nodeId === activeExternal;
			const sigma = sigmaRef.current;
			const graph = graphRef.current;
			const container = containerRef.current;
			if (!sigma || !graph) {
				pendingFocusRef.current = isPersistentThesis ? null : nodeId;
				return;
			}
			if (!graph.hasNode(nodeId)) {
				pendingFocusRef.current = null;
				return;
			}
			if (isPersistentThesis) {
				pendingFocusRef.current = null;
				if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) {
					return;
				}
				const cached = radialCameraRef.current;
				if (cached && cached.nodeId === nodeId) {
					moveCamera(sigma, { x: cached.targetX, y: cached.targetY, ratio: cached.ratio }, FOCUS_NODE_DURATION_MS);
					return;
				}
				const evSet = evSets.get(nodeId);
				if (evSet) {
					const chrome = refreshUiChrome();
					const radialCamera = applyRadialThesisLayout(
						sigma,
						graph,
						nodeId,
						evSet,
						container,
						savedPositionsRef,
						chrome.focusPillBottom,
					);
					appliedRadialKeyRef.current = `${nodeId}|${computeEvidenceFingerprint(evSet)}|${prevDataRef.current ?? ""}`;
					radialCameraRef.current = { nodeId, ...radialCamera };
					moveCamera(
						sigma,
						{ x: radialCamera.targetX, y: radialCamera.targetY, ratio: radialCamera.ratio },
						FOCUS_NODE_DURATION_MS,
					);
					return;
				}
			}
			if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) {
				pendingFocusRef.current = nodeId;
				return;
			}
			const cameraTarget = computeFindingCamera(sigma, graph, nodeId);
			pendingFocusRef.current = null;
			if (cameraTarget) {
				moveCamera(sigma, cameraTarget, FOCUS_NODE_DURATION_MS);
			}
		},
		[containerRef, refreshUiChrome, computeFindingCamera],
	);

	return {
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
	};
}
