import type Graph from "graphology";
import type Sigma from "sigma";
import type { CameraState } from "sigma/types";
import type { PositionMap } from "./graphBuilder";
import type { BadgePlacement } from "./labelRenderer";

export interface BBox {
	x: [number, number];
	y: [number, number];
}

export const DEFAULT_CAMERA_RATIO = 1.2;
export const COMPACT_CAMERA_RATIO = 1.28;
export const MIN_CAMERA_RATIO = 0.25;
export const MAX_CAMERA_RATIO = 2.5;
export const DESKTOP_STAGE_PADDING = 64;
export const COMPACT_STAGE_PADDING = 36;
export const COMPACT_VIEWPORT_WIDTH = 500;
export const COMPACT_NODE_SCALE = 0.78;
export const DESKTOP_LABEL_SIZE = 12;
export const COMPACT_LABEL_SIZE = 10;
export const MIN_FIT_RATIO = 0.35;
export const MAX_FIT_RATIO = 2.0;
export const MIN_THESIS_FOCUS_RATIO = 0.55;
export const MAX_THESIS_FOCUS_RATIO = 1.55;
export const MIN_FINDING_FOCUS_RATIO = 0.52;
export const MAX_FINDING_FOCUS_RATIO = 1.15;
export const ISOLATED_FINDING_FOCUS_RATIO = 0.65;

const FALLBACK_GRAPH_SPAN = 1000;

export function isCompactWidth(width: number): boolean {
	return width > 0 && width < COMPACT_VIEWPORT_WIDTH;
}

export function getDefaultCameraRatioForWidth(width: number): number {
	return isCompactWidth(width) ? COMPACT_CAMERA_RATIO : DEFAULT_CAMERA_RATIO;
}

export function getStagePaddingForWidth(width: number): number {
	return isCompactWidth(width) ? COMPACT_STAGE_PADDING : DESKTOP_STAGE_PADDING;
}

export function isValidBBox(bbox: BBox | null | undefined): bbox is BBox {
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

export function computePinnedBBox(pinnedPositions?: PositionMap): BBox | null {
	if (!pinnedPositions || pinnedPositions.size < 2) return null;
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const pos of pinnedPositions.values()) {
		if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue;
		if (pos.x < minX) minX = pos.x;
		if (pos.x > maxX) maxX = pos.x;
		if (pos.y < minY) minY = pos.y;
		if (pos.y > maxY) maxY = pos.y;
	}
	if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
	return { x: [minX, maxX], y: [minY, maxY] };
}

export function computeGraphExtent(graph: Graph): BBox {
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;

	graph.forEachNode((_node, attrs) => {
		const x = attrs.x;
		const y = attrs.y;
		if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	});

	if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
		return { x: [0, 1], y: [0, 1] };
	}
	return { x: [minX, maxX], y: [minY, maxY] };
}

export function needsSigmaDisplayRefresh(
	sigma: Pick<Sigma, "getDimensions"> & { needToProcess?: boolean },
	container: Pick<HTMLElement, "offsetWidth" | "offsetHeight"> | null,
): boolean {
	if (sigma.needToProcess !== false) return true;
	if (!container || container.offsetWidth <= 0 || container.offsetHeight <= 0) return false;
	const dims = sigma.getDimensions();
	return dims.width !== container.offsetWidth || dims.height !== container.offsetHeight;
}

// Always derive the live extent from graph coordinates (or customBBox) rather than sigma.getBBox(),
// because Sigma resets nodeExtent to [0, 1] during scheduleRefresh / setSettings until process() runs.
export function getEffectiveBBox(sigma: Pick<Sigma, "getCustomBBox">, graph: Graph): BBox {
	const custom = sigma.getCustomBBox();
	if (isValidBBox(custom)) {
		return custom;
	}
	return computeGraphExtent(graph);
}

// Choose ring start angle so no evidence node ever sits at -PI/2 directly under the center thesis badge.
export function computeRadialRingStartAngle(count: number): number {
	if (count <= 1) return Math.PI / 2;
	if (count % 2 === 1) return Math.PI / 2;
	if ((count / 2) % 2 === 1) return 0;
	return Math.PI / count;
}

export function computeRadialBadgePlacement(angle: number): BadgePlacement {
	const sinA = Math.sin(angle);
	if (sinA > 0.25) return "above";
	if (sinA < -0.25) return "below";
	return Math.cos(angle) >= 0 ? "right" : "left";
}

export interface RadialNodePlacement {
	id: string;
	x: number;
	y: number;
	angle: number;
	badgePlacement: BadgePlacement;
}

export interface RadialThesisLayout {
	centerX: number;
	centerY: number;
	ringRadius: number;
	thesisPlacement: { x: number; y: number; badgePlacement: BadgePlacement };
	evidencePlacements: RadialNodePlacement[];
}

export function computeRadialThesisLayout(baseBBox: BBox, evidenceIds: ReadonlyArray<string>): RadialThesisLayout {
	const centerX = (baseBBox.x[0] + baseBBox.x[1]) / 2;
	const centerY = (baseBBox.y[0] + baseBBox.y[1]) / 2;
	const rawSpan = Math.max(baseBBox.x[1] - baseBBox.x[0], baseBBox.y[1] - baseBBox.y[0]);
	const gRange = Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : FALLBACK_GRAPH_SPAN;

	const n = evidenceIds.length;
	const ringFraction = Math.min(0.36, 0.28 + Math.max(0, n - 5) * 0.015);
	const ringRadius = gRange * ringFraction;
	const startAngle = computeRadialRingStartAngle(n);

	const evidencePlacements: RadialNodePlacement[] = [];
	for (let i = 0; i < n; i++) {
		const angle = startAngle + (2 * Math.PI * i) / n;
		evidencePlacements.push({
			id: evidenceIds[i],
			x: centerX + Math.cos(angle) * ringRadius,
			y: centerY + Math.sin(angle) * ringRadius,
			angle,
			badgePlacement: computeRadialBadgePlacement(angle),
		});
	}

	return {
		centerX,
		centerY,
		ringRadius,
		thesisPlacement: { x: centerX, y: centerY, badgePlacement: "below" },
		evidencePlacements,
	};
}

export interface SafeFitCameraInput {
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
	maxRadius: number;
	viewportWidth: number;
	viewportHeight: number;
	scaleAtRatio1: number;
	hasFocusPill: boolean;
	hasTitleBadges: boolean;
	focusPillBottom?: number;
	minRatio?: number;
	maxRatio?: number;
	defaultRatio?: number;
}

export function computeSafeFitCamera(input: SafeFitCameraInput): Partial<CameraState> {
	const defaultRatio = input.defaultRatio ?? getDefaultCameraRatioForWidth(input.viewportWidth);
	const restingView: Partial<CameraState> = { x: 0.5, y: 0.5, ratio: defaultRatio };
	if (
		input.viewportWidth <= 0 ||
		input.viewportHeight <= 0 ||
		!Number.isFinite(input.scaleAtRatio1) ||
		input.scaleAtRatio1 <= 0 ||
		!Number.isFinite(input.minX) ||
		!Number.isFinite(input.maxX) ||
		!Number.isFinite(input.minY) ||
		!Number.isFinite(input.maxY)
	) {
		return restingView;
	}

	const compact = isCompactWidth(input.viewportWidth);
	const nodePad = Math.min(36, Math.max(18, input.maxRadius + 8));
	const badgeVerticalPad = input.hasTitleBadges ? (compact ? 28 : 32) : 0;
	const badgeHorizontalPad = input.hasTitleBadges ? (compact ? 22 : 68) : 0;

	const pillClearance = input.hasFocusPill
		? Math.max(compact ? 94 : 68, (input.focusPillBottom ?? 0) + 12)
		: compact
			? 20
			: 28;

	const marginLeft = (compact ? 24 : 58) + nodePad + badgeHorizontalPad;
	const marginRight = (compact ? 24 : 28) + nodePad + badgeHorizontalPad;
	const marginTop = pillClearance + nodePad + badgeVerticalPad;
	const marginBottom = (compact ? 42 : 30) + nodePad + badgeVerticalPad;

	const safeWidth = Math.max(80, input.viewportWidth - marginLeft - marginRight);
	const safeHeight = Math.max(80, input.viewportHeight - marginTop - marginBottom);

	const spanX = Math.max(0, input.maxX - input.minX);
	const spanY = Math.max(0, input.maxY - input.minY);
	const midX = (input.minX + input.maxX) / 2;
	const midY = (input.minY + input.maxY) / 2;

	const minRatio = input.minRatio ?? MIN_FIT_RATIO;
	const maxRatio = input.maxRatio ?? MAX_FIT_RATIO;
	const ratioX = spanX > 0 ? (spanX * input.scaleAtRatio1) / safeWidth : 0;
	const ratioY = spanY > 0 ? (spanY * input.scaleAtRatio1) / safeHeight : 0;
	const rawRatio = Math.max(ratioX, ratioY);
	const ratio =
		rawRatio > 0 && Number.isFinite(rawRatio)
			? Math.max(minRatio, Math.min(maxRatio, rawRatio))
			: Math.max(minRatio, Math.min(maxRatio, defaultRatio));

	const camX = midX - ((marginLeft - marginRight) / 2) * (ratio / input.scaleAtRatio1);
	const camY = midY + ((marginTop - marginBottom) / 2) * (ratio / input.scaleAtRatio1);
	if (!Number.isFinite(camX) || !Number.isFinite(camY)) {
		return restingView;
	}

	return { x: camX, y: camY, ratio };
}
