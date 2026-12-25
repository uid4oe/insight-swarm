import type Graph from "graphology";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Sigma from "sigma";
import type { CameraState, MouseCoords } from "sigma/types";
import { GRAPH_COLORS } from "../../lib/constants";
import { prefersReducedMotion } from "../../lib/dom";
import type { AgentId, Connection, ConnectionRelationship, Finding, InvestmentThesis } from "../../lib/types";
import { NodeBorderedCircleProgram } from "./circleNodeProgram";
import { NodeDiamondProgram } from "./diamondNodeProgram";
import { buildGraph, type PositionMap } from "./graphBuilder";
import { mergeGraph } from "./graphMerge";
import { createEdgeReducer, createNodeReducer } from "./highlightReducers";
import { drawLabel as drawLabelBase } from "./labelRenderer";

const DEFAULT_CAMERA_RATIO = 1.2;
const COMPACT_CAMERA_RATIO = 1.28;
const FOCUS_NODE_RATIO = 0.45;
const FOCUS_NODE_DURATION_MS = 350;
const DESKTOP_STAGE_PADDING = 64;
const COMPACT_STAGE_PADDING = 36;
const COMPACT_VIEWPORT_WIDTH = 500;
const COMPACT_NODE_SCALE = 0.78;
const DESKTOP_LABEL_SIZE = 12;
const COMPACT_LABEL_SIZE = 10;
const ZOOM_STEP_FACTOR = 1.5;
const MIN_FIT_RATIO = 0.35;
const MAX_FIT_RATIO = 2.0;

function isCompactWidth(width: number): boolean {
	return width > 0 && width < COMPACT_VIEWPORT_WIDTH;
}

function getDefaultCameraRatio(container: HTMLDivElement | null): number {
	return container && isCompactWidth(container.clientWidth) ? COMPACT_CAMERA_RATIO : DEFAULT_CAMERA_RATIO;
}

function getStagePadding(container: HTMLDivElement | null): number {
	return container && isCompactWidth(container.clientWidth) ? COMPACT_STAGE_PADDING : DESKTOP_STAGE_PADDING;
}

// Sigma v3 divides elapsed time by duration; duration: 0 produces 0/0 = NaN.
function moveCamera(sigma: Sigma, target: Partial<CameraState>, durationMs: number): void {
	const camera = sigma.getCamera();
	if (prefersReducedMotion()) {
		camera.setState(target);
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

function ensureSigmaDisplayProcessed(sigma: Sigma): void {
	const sigmaInternal = sigma as unknown as { needToProcess?: boolean };
	if (sigmaInternal.needToProcess !== false) {
		sigma.refresh();
	}
}

function computeEvidenceFingerprint(evidenceSet: ReadonlySet<string>): string {
	return [...evidenceSet].sort().join(",");
}

function computeVisibleFitCamera(
	sigma: Sigma,
	graph: Graph,
	container: HTMLDivElement | null,
	hasFocusPill: boolean,
): Partial<CameraState> {
	const defaultRatio = getDefaultCameraRatio(container);
	const restingView: Partial<CameraState> = { x: 0.5, y: 0.5, ratio: defaultRatio };
	if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) {
		return restingView;
	}

	ensureSigmaDisplayProcessed(sigma);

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

	if (visibleCount <= 1) {
		return restingView;
	}

	const spanX = maxX - minX;
	const spanY = maxY - minY;
	const allVisible = visibleCount === totalNodes;
	if (allVisible && (!sigma.getCustomBBox() || spanX >= 0.85 || spanY >= 0.85)) {
		return restingView;
	}

	const width = container.clientWidth;
	const height = container.clientHeight;
	const compact = isCompactWidth(width);
	const nodePad = Math.min(36, Math.max(18, maxRadius + 8));
	const marginLeft = (compact ? 52 : 60) + nodePad;
	const marginRight = (compact ? 16 : 24) + nodePad;
	const marginTop = (hasFocusPill ? (compact ? 64 : 68) : compact ? 24 : 32) + nodePad;
	const marginBottom = (compact ? 24 : 32) + nodePad;

	const safeWidth = Math.max(80, width - marginLeft - marginRight);
	const safeHeight = Math.max(80, height - marginTop - marginBottom);

	const currState = sigma.getCamera().getState();
	const p0 = sigma.framedGraphToViewport({ x: 0, y: 0 });
	const p1 = sigma.framedGraphToViewport({ x: 1, y: 0 });
	const scaleAtRatio1 = Math.hypot(p1.x - p0.x, p1.y - p0.y) * currState.ratio;
	if (!Number.isFinite(scaleAtRatio1) || scaleAtRatio1 <= 0) {
		return restingView;
	}

	const midX = (minX + maxX) / 2;
	const midY = (minY + maxY) / 2;
	const ratioX = spanX > 0 ? (spanX * scaleAtRatio1) / safeWidth : 0;
	const ratioY = spanY > 0 ? (spanY * scaleAtRatio1) / safeHeight : 0;
	const rawRatio = Math.max(ratioX, ratioY);
	const ratio =
		rawRatio > 0 && Number.isFinite(rawRatio)
			? Math.max(MIN_FIT_RATIO, Math.min(MAX_FIT_RATIO, rawRatio))
			: defaultRatio;

	const camX = midX - ((marginLeft - marginRight) / 2) * (ratio / scaleAtRatio1);
	const camY = midY + ((marginTop - marginBottom) / 2) * (ratio / scaleAtRatio1);
	if (!Number.isFinite(camX) || !Number.isFinite(camY)) {
		return restingView;
	}

	return { x: camX, y: camY, ratio };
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
	const centerX = (baseBBox.x[0] + baseBBox.x[1]) / 2;
	const centerY = (baseBBox.y[0] + baseBBox.y[1]) / 2;
	const gRange = Math.max(baseBBox.x[1] - baseBBox.x[0], baseBBox.y[1] - baseBBox.y[0]) || 1;

	const evidenceArr = [...evidenceSet].filter((id) => graph.hasNode(id));
	const ringRadius = gRange * 0.27;
	const n = evidenceArr.length;

	graph.mergeNodeAttributes(thesisNodeId, { x: centerX, y: centerY, badgePlacement: "below" });
	for (let i = 0; i < n; i++) {
		const angle = (2 * Math.PI * i) / n - Math.PI / 2;
		// Sigma graph Y points up on screen, so positive sin(angle) sits in the upper ring arc.
		graph.mergeNodeAttributes(evidenceArr[i], {
			x: centerX + Math.cos(angle) * ringRadius,
			y: centerY + Math.sin(angle) * ringRadius,
			badgePlacement: Math.sin(angle) > 0.25 ? "above" : "below",
		});
	}

	sigma.refresh();

	const postBBox = getEffectiveBBox(sigma, graph);
	const postSpan = Math.max(postBBox.x[1] - postBBox.x[0], postBBox.y[1] - postBBox.y[0]) || 1;
	const postMidX = (postBBox.x[0] + postBBox.x[1]) / 2;
	const postMidY = (postBBox.y[0] + postBBox.y[1]) / 2;
	const centerDisplay = sigma.getNodeDisplayData(thesisNodeId);
	const targetX =
		centerDisplay && Number.isFinite(centerDisplay.x) ? centerDisplay.x : 0.5 + (centerX - postMidX) / postSpan;
	const targetY =
		centerDisplay && Number.isFinite(centerDisplay.y) ? centerDisplay.y : 0.5 + (centerY - postMidY) / postSpan;

	const ringNormDiameter = n > 0 ? (ringRadius * 2) / postSpan : 0;
	let ratio = 0.55;
	if (n > 0) {
		const stagePad = getStagePadding(container);
		const currRatio = sigma.getCamera().getState().ratio;
		const p0 = sigma.graphToViewport({ x: centerX, y: centerY });
		const p1 = sigma.graphToViewport({ x: centerX + ringRadius, y: centerY });
		const currentRadiusPx = Math.hypot(p1.x - p0.x, p1.y - p0.y);
		const rawMin = container ? Math.min(container.clientWidth, container.clientHeight) : 0;
		const minDim = rawMin > stagePad * 2 ? rawMin - stagePad * 2 : 0;
		const targetRatio =
			minDim > 0 &&
			Number.isFinite(currentRadiusPx) &&
			currentRadiusPx > 0 &&
			Number.isFinite(currRatio) &&
			currRatio > 0
				? (2 * currentRadiusPx * currRatio) / (0.65 * minDim)
				: ringNormDiameter / 0.65;
		ratio = Math.min(1.45, Math.max(0.28, targetRatio));
	}

	return { targetX, targetY, ratio };
}

function computePinnedBBox(pinnedPositions?: PositionMap): { x: [number, number]; y: [number, number] } | null {
	if (!pinnedPositions || pinnedPositions.size < 2) return null;
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const pos of pinnedPositions.values()) {
		if (pos.x < minX) minX = pos.x;
		if (pos.x > maxX) maxX = pos.x;
		if (pos.y < minY) minY = pos.y;
		if (pos.y > maxY) maxY = pos.y;
	}
	if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
	return { x: [minX, maxX], y: [minY, maxY] };
}

function isValidBBox(bbox: { x: [number, number]; y: [number, number] } | null | undefined): bbox is {
	x: [number, number];
	y: [number, number];
} {
	return Boolean(
		bbox &&
			Number.isFinite(bbox.x[0]) &&
			Number.isFinite(bbox.x[1]) &&
			Number.isFinite(bbox.y[0]) &&
			Number.isFinite(bbox.y[1]) &&
			bbox.x[1] > bbox.x[0] &&
			bbox.y[1] > bbox.y[0],
	);
}

function getEffectiveBBox(sigma: Sigma, graph: Graph): { x: [number, number]; y: [number, number] } {
	const custom = sigma.getCustomBBox();
	if (isValidBBox(custom)) {
		return custom;
	}
	const bbox = sigma.getBBox();
	if (isValidBBox(bbox)) {
		return bbox;
	}
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	graph.forEachNode((_n, attrs) => {
		if (attrs.x < minX) minX = attrs.x;
		if (attrs.x > maxX) maxX = attrs.x;
		if (attrs.y < minY) minY = attrs.y;
		if (attrs.y > maxY) maxY = attrs.y;
	});
	if (!Number.isFinite(minX)) return { x: [0, 1], y: [0, 1] };
	return { x: [minX, maxX], y: [minY, maxY] };
}

export interface TooltipData {
	x: number;
	y: number;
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
}

export function useSigmaInstance({
	containerRef,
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
	const savedPositionsRef = useRef<Map<string, { x: number; y: number }> | null>(null);
	const radialCameraRef = useRef<{ nodeId: string; targetX: number; targetY: number; ratio: number } | null>(null);
	const appliedRadialKeyRef = useRef<string | null>(null);
	const prevPersistentRef = useRef(false);
	const cachedPositionsRef = useRef<PositionMap>(new Map());
	const pendingFocusRef = useRef<string | null>(null);
	const cameraListenerRef = useRef<(() => void) | null>(null);
	const pinnedEdgeRef = useRef<string | null>(null);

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

	const latestFocusRef = useRef({
		externalHighlight,
		persistentHighlight,
		thesisEvidenceSets,
	});
	latestFocusRef.current = {
		externalHighlight,
		persistentHighlight,
		thesisEvidenceSets,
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
	};

	const focusedEvidenceKey = useMemo(() => {
		if (!persistentHighlight || !externalHighlight) return null;
		const evidenceSet = thesisEvidenceSets.get(externalHighlight);
		if (!evidenceSet) return null;
		return computeEvidenceFingerprint(evidenceSet);
	}, [persistentHighlight, externalHighlight, thesisEvidenceSets]);

	const hasData = visibleFindings.length > 0 || theses.length > 0;

	useEffect(() => {
		if (!sigmaRef.current || !graphRef.current || !prevDataRef.current) return;
		if (prevDataRef.current === fingerprintStr) return;

		const {
			visibleFindings: vf,
			connections: cn,
			theses: th,
			agentColorFn: acf,
			pinnedPositions: pinned,
			findingIndexMap: fIdx,
			thesisIndexMap: tIdx,
		} = latestDataRef.current;
		const sigma = sigmaRef.current;
		const graph = graphRef.current;

		// Restore pre-ring coordinates before merging so pushApart and pinned merges never touch radial positions.
		const hadSavedRing = restoreSavedGraphPositions(graph, savedPositionsRef);
		if (hadSavedRing) {
			appliedRadialKeyRef.current = null;
		}

		const effectivePinned = pinned ?? (cachedPositionsRef.current.size > 0 ? cachedPositionsRef.current : undefined);
		const { removed } = mergeGraph(graph, vf, cn, th, acf, effectivePinned, fIdx, tIdx);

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

		const activeThesis = focusedThesisRef.current;
		let didRadialRefresh = false;
		if (activeThesis && graph.hasNode(activeThesis)) {
			const evSet = latestFocusRef.current.thesisEvidenceSets.get(activeThesis);
			if (evSet) {
				const radialCamera = applyRadialThesisLayout(
					sigma,
					graph,
					activeThesis,
					evSet,
					containerRef.current,
					savedPositionsRef,
				);
				appliedRadialKeyRef.current = `${activeThesis}|${computeEvidenceFingerprint(evSet)}|${fingerprintStr}`;
				prevPersistentRef.current = true;
				radialCameraRef.current = { nodeId: activeThesis, ...radialCamera };
				moveCamera(sigma, { x: radialCamera.targetX, y: radialCamera.targetY, ratio: radialCamera.ratio }, 300);
				didRadialRefresh = true;
			} else if (hadSavedRing) {
				appliedRadialKeyRef.current = null;
				prevPersistentRef.current = false;
				radialCameraRef.current = null;
				moveCamera(
					sigma,
					computeVisibleFitCamera(
						sigma,
						graph,
						containerRef.current,
						Boolean(latestFocusRef.current.externalHighlight),
					),
					400,
				);
			}
		} else if (hadSavedRing) {
			appliedRadialKeyRef.current = null;
			prevPersistentRef.current = false;
			radialCameraRef.current = null;
			moveCamera(
				sigma,
				computeVisibleFitCamera(sigma, graph, containerRef.current, Boolean(latestFocusRef.current.externalHighlight)),
				400,
			);
		}

		prevDataRef.current = fingerprintStr;
		if (!didRadialRefresh) {
			sigma.scheduleRefresh();
		}
	}, [fingerprintStr, containerRef]);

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
			);
			graphRef.current = graph;

			if (!d.pinnedPositions) {
				cachedPositionsRef.current = new Map();
				graph.forEachNode((id, attrs) => {
					cachedPositionsRef.current.set(id, { x: attrs.x, y: attrs.y });
				});
			}

			const captorMs = prefersReducedMotion() ? 1 : 200;

			try {
				sigma = new Sigma(graph, container, {
					allowInvalidContainer: true,
					enableEdgeEvents: true,
					nodeProgramClasses: {
						circle: NodeBorderedCircleProgram,
						diamond: NodeDiamondProgram,
					},
					defaultNodeColor: GRAPH_COLORS.defaultNode,
					defaultNodeType: "circle",
					defaultEdgeColor: GRAPH_COLORS.defaultEdge,
					defaultEdgeType: "arrow",
					labelFont: '"Geist Mono", "SF Mono", Menlo, monospace',
					labelSize: compactAtInit ? COMPACT_LABEL_SIZE : DESKTOP_LABEL_SIZE,
					labelWeight: "500",
					labelColor: { color: "#888" },
					labelDensity: 100,
					labelGridCellSize: 10,
					labelRenderedSizeThreshold: 0,
					renderLabels: true,
					renderEdgeLabels: false,
					stagePadding: compactAtInit ? COMPACT_STAGE_PADDING : DESKTOP_STAGE_PADDING,
					zoomDuration: captorMs,
					doubleClickZoomingDuration: captorMs,
					inertiaDuration: captorMs,
					minEdgeThickness: 1.15,
					zIndex: true,
					defaultDrawNodeLabel: drawLabelBase,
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
				if (!activeSigma || !activeGraph || container.clientWidth === 0 || container.clientHeight === 0) return;

				const nextWidth = container.clientWidth;
				const nextHeight = container.clientHeight;
				const nextDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
				const dprChanged = nextDpr !== lastDprRef.current;
				const sizeChanged = nextWidth !== lastSizeRef.current.width || nextHeight !== lastSizeRef.current.height;
				if (!dprChanged && !sizeChanged) return;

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

				activeSigma.resize(dprChanged);
				activeSigma.refresh();

				const activeThesis = focusedThesisRef.current;
				if (activeThesis && activeGraph.hasNode(activeThesis)) {
					const evSet = latestFocusRef.current.thesisEvidenceSets.get(activeThesis);
					if (evSet) {
						const radialCamera = applyRadialThesisLayout(
							activeSigma,
							activeGraph,
							activeThesis,
							evSet,
							container,
							savedPositionsRef,
						);
						appliedRadialKeyRef.current = `${activeThesis}|${computeEvidenceFingerprint(evSet)}|${prevDataRef.current ?? ""}`;
						radialCameraRef.current = { nodeId: activeThesis, ...radialCamera };
						moveCamera(
							activeSigma,
							{ x: radialCamera.targetX, y: radialCamera.targetY, ratio: radialCamera.ratio },
							200,
						);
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
					const nextDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
					const dprChanged = nextDpr !== lastDprRef.current;
					const sizeChanged =
						container.clientWidth !== lastSizeRef.current.width ||
						container.clientHeight !== lastSizeRef.current.height;
					if (dprChanged || sizeChanged) {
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
				if (!graph.hasNode(node) || sigma.getNodeDisplayData(node)?.hidden) return;
				pinnedEdgeRef.current = null;
				setHoveredEdge(null);
				setEdgeTooltipData(null);
				setHoveredNode(node);
				const attrs = graph.getNodeAttributes(node);
				const viewportPos = sigma.graphToViewport({ x: attrs.x, y: attrs.y });
				const containerRect = container.getBoundingClientRect();
				setTooltipData({
					x: containerRect.left + viewportPos.x,
					y: containerRect.top + viewportPos.y,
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
			if (pendingFocus && graph.hasNode(pendingFocus)) {
				const targetDisplay = sigma.getNodeDisplayData(pendingFocus);
				if (
					targetDisplay &&
					!targetDisplay.hidden &&
					Number.isFinite(targetDisplay.x) &&
					Number.isFinite(targetDisplay.y)
				) {
					moveCamera(
						sigma,
						{ x: targetDisplay.x, y: targetDisplay.y, ratio: FOCUS_NODE_RATIO },
						FOCUS_NODE_DURATION_MS,
					);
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
	}, [hasData, containerRef, webglError, retryNonce]);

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

	// biome-ignore lint/correctness/useExhaustiveDependencies: sigmaReady ensures reducers apply after async Sigma init
	useEffect(() => {
		const sigma = sigmaRef.current;
		const graph = graphRef.current;
		if (!sigma || !graph) return;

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
		sigmaReady,
	]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: sigmaReady ensures focus applies after async Sigma init
	useEffect(() => {
		const sigma = sigmaRef.current;
		const graph = graphRef.current;
		if (!sigma || !graph) return;

		const wasPersistent = prevPersistentRef.current;
		const isPersistent = persistentHighlight && !!externalHighlight;
		prevPersistentRef.current = isPersistent;

		if (isPersistent && externalHighlight) {
			const evidenceSet = latestFocusRef.current.thesisEvidenceSets.get(externalHighlight);
			if (!evidenceSet || focusedEvidenceKey === null || !graph.hasNode(externalHighlight)) {
				appliedRadialKeyRef.current = null;
				radialCameraRef.current = null;
				if (restoreSavedGraphPositions(graph, savedPositionsRef)) {
					sigma.scheduleRefresh();
				}
				if (wasPersistent) {
					moveCamera(
						sigma,
						computeVisibleFitCamera(sigma, graph, containerRef.current, Boolean(externalHighlight)),
						400,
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
				containerRef.current,
				savedPositionsRef,
			);
			appliedRadialKeyRef.current = radialToken;
			radialCameraRef.current = { nodeId: externalHighlight, ...radialCamera };
			moveCamera(sigma, { x: radialCamera.targetX, y: radialCamera.targetY, ratio: radialCamera.ratio }, 400);
		} else if (wasPersistent && !isPersistent) {
			appliedRadialKeyRef.current = null;
			radialCameraRef.current = null;
			if (restoreSavedGraphPositions(graph, savedPositionsRef)) {
				sigma.scheduleRefresh();
			}
			moveCamera(sigma, computeVisibleFitCamera(sigma, graph, containerRef.current, Boolean(externalHighlight)), 400);
		}
	}, [persistentHighlight, externalHighlight, focusedEvidenceKey, sigmaReady, containerRef]);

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
		moveCamera(
			sigma,
			computeVisibleFitCamera(sigma, graph, containerRef.current, Boolean(latestFocusRef.current.externalHighlight)),
			300,
		);
	}, [containerRef]);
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
			const sigma = sigmaRef.current;
			const graph = graphRef.current;
			if (!sigma || !graph) {
				pendingFocusRef.current = nodeId;
				return;
			}
			if (!graph.hasNode(nodeId)) {
				pendingFocusRef.current = null;
				return;
			}
			const {
				externalHighlight: activeExternal,
				persistentHighlight: isPersistentMode,
				thesisEvidenceSets: evSets,
			} = latestFocusRef.current;
			if (isPersistentMode && nodeId === activeExternal) {
				pendingFocusRef.current = null;
				const cached = radialCameraRef.current;
				if (cached && cached.nodeId === nodeId) {
					moveCamera(sigma, { x: cached.targetX, y: cached.targetY, ratio: cached.ratio }, FOCUS_NODE_DURATION_MS);
					return;
				}
				const evSet = evSets.get(nodeId);
				if (evSet) {
					const radialCamera = applyRadialThesisLayout(
						sigma,
						graph,
						nodeId,
						evSet,
						containerRef.current,
						savedPositionsRef,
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
			ensureSigmaDisplayProcessed(sigma);
			const display = sigma.getNodeDisplayData(nodeId);
			if (!display || display.hidden || !Number.isFinite(display.x) || !Number.isFinite(display.y)) {
				pendingFocusRef.current = null;
				return;
			}
			pendingFocusRef.current = null;
			moveCamera(sigma, { x: display.x, y: display.y, ratio: FOCUS_NODE_RATIO }, FOCUS_NODE_DURATION_MS);
		},
		[containerRef],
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
