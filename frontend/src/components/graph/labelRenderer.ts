import { truncateExcerpt } from "../../lib/format";
import { parseTheme, type Theme } from "../../lib/theme";
import { getGraphThemePalette } from "./graphTheme";

const BADGE_MARGIN = 8;
const BADGE_GAP = 5;
const NODE_CLEARANCE = 4;
const UI_OBSTACLE_CLEARANCE = 6;
const TOP_LEFT_CLEARANCE = 48;
const TOP_LEFT_ZONE_WIDTH = 460;
const COMPACT_LABEL_SIZE_THRESHOLD = 10;
const MAX_MEASURE_CACHE_ENTRIES = 500;

const textWidthCache = new Map<string, number>();

export function clearTextWidthCache(): void {
	textWidthCache.clear();
}

export function measureCachedTextWidth(context: CanvasRenderingContext2D, text: string, badgeFont: string): number {
	const key = `${badgeFont}|${text}`;
	const cached = textWidthCache.get(key);
	if (cached !== undefined) return cached;
	context.font = badgeFont;
	const width = context.measureText(text).width;
	if (textWidthCache.size >= MAX_MEASURE_CACHE_ENTRIES) {
		textWidthCache.clear();
	}
	textWidthCache.set(key, width);
	return width;
}

export type BadgePlacement = "above" | "below" | "left" | "right";

export interface ScreenRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface NodeObstacle {
	id: string;
	x: number;
	y: number;
	radius: number;
}

export interface BadgeGeometryInput {
	x: number;
	y: number;
	radius: number;
	fullTitle: string;
	preferredPlacement?: BadgePlacement;
	labelSize: number;
	viewportWidth: number;
	viewportHeight: number;
	measureTextWidth: (text: string, font: string) => number;
}

export interface BadgeGeometry {
	text: string;
	font: string;
	fontSize: number;
	placement: BadgePlacement;
	pillX: number;
	pillY: number;
	pillW: number;
	pillH: number;
	strokeX: number;
	strokeY: number;
	strokeW: number;
	strokeH: number;
	textX: number;
	textY: number;
}

export interface BadgeLayoutItem {
	id: string;
	x: number;
	y: number;
	radius: number;
	fullTitle: string;
	preferredPlacement?: BadgePlacement;
	priority: number;
}

export interface BadgeLayoutOptions {
	labelSize: number;
	viewportWidth: number;
	viewportHeight: number;
	uiObstacles?: ReadonlyArray<ScreenRect>;
	measureTextWidth: (text: string, font: string) => number;
}

export interface PlacedBadge extends BadgeGeometry {
	id: string;
	anchorX: number;
	anchorY: number;
	anchorRadius: number;
	needsStem: boolean;
}

function buildBadgeBox(
	text: string,
	font: string,
	fontSize: number,
	placement: BadgePlacement,
	pillX: number,
	pillY: number,
	pillW: number,
	pillH: number,
): BadgeGeometry {
	return {
		text,
		font,
		fontSize,
		placement,
		pillX,
		pillY,
		pillW,
		pillH,
		strokeX: pillX + 0.5,
		strokeY: pillY + 0.5,
		strokeW: Math.max(1, pillW - 1),
		strokeH: Math.max(1, pillH - 1),
		textX: pillX + pillW / 2,
		textY: pillY + pillH / 2,
	};
}

function clampCoord(raw: number, min: number, max: number): number {
	const clamped = Math.max(min, Math.min(raw, max));
	return Math.max(min, Math.min(Math.round(clamped), Math.floor(max)));
}

function computeRawAnchor(
	x: number,
	y: number,
	radius: number,
	pillW: number,
	pillH: number,
	placement: BadgePlacement,
	gap: number,
): { rawX: number; rawY: number } {
	switch (placement) {
		case "above":
			return { rawX: x - pillW / 2, rawY: y - radius - gap - pillH };
		case "below":
			return { rawX: x - pillW / 2, rawY: y + radius + gap };
		case "right":
			return { rawX: x + radius + gap, rawY: y - pillH / 2 };
		case "left":
			return { rawX: x - radius - gap - pillW, rawY: y - pillH / 2 };
	}
}

export function computeBadgeGeometry(input: BadgeGeometryInput): BadgeGeometry {
	const isCompact = input.labelSize <= COMPACT_LABEL_SIZE_THRESHOLD;
	const maxChars = isCompact ? 20 : 30;
	const fontSize = isCompact ? 9.5 : 10.5;
	const font = `500 ${fontSize}px "Geist", system-ui, -apple-system, sans-serif`;
	const text = truncateExcerpt(input.fullTitle, maxChars);
	const textWidth = input.measureTextWidth(text, font);
	const padX = isCompact ? 6 : 7;
	const pillH = isCompact ? 17 : 19;
	const pillW = Math.ceil(textWidth + padX * 2);

	const viewW = input.viewportWidth;
	const viewH = input.viewportHeight;
	const gap = isCompact ? 4 : 5;
	let placement: BadgePlacement = input.preferredPlacement ?? "below";

	if (placement === "left" || placement === "right") {
		const primary = computeRawAnchor(input.x, input.y, input.radius, pillW, pillH, placement, gap);
		if (viewW > 0) {
			if (placement === "right" && primary.rawX + pillW > viewW - BADGE_MARGIN) {
				const flipped = computeRawAnchor(input.x, input.y, input.radius, pillW, pillH, "left", gap);
				if (flipped.rawX >= BADGE_MARGIN) {
					placement = "left";
				}
			} else if (placement === "left" && primary.rawX < BADGE_MARGIN) {
				const flipped = computeRawAnchor(input.x, input.y, input.radius, pillW, pillH, "right", gap);
				if (flipped.rawX + pillW <= viewW - BADGE_MARGIN) {
					placement = "right";
				}
			}
		}
		const anchor = computeRawAnchor(input.x, input.y, input.radius, pillW, pillH, placement, gap);
		const pillX =
			viewW > 0
				? clampCoord(anchor.rawX, BADGE_MARGIN, Math.max(BADGE_MARGIN, viewW - pillW - BADGE_MARGIN))
				: Math.round(anchor.rawX);
		const pillY =
			viewH > 0
				? clampCoord(anchor.rawY, BADGE_MARGIN, Math.max(BADGE_MARGIN, viewH - pillH - BADGE_MARGIN))
				: Math.round(anchor.rawY);
		return buildBadgeBox(text, font, fontSize, placement, pillX, pillY, pillW, pillH);
	}

	const rawPillX = input.x - pillW / 2;
	const maxPillX = viewW > 0 ? Math.max(BADGE_MARGIN, viewW - pillW - BADGE_MARGIN) : rawPillX;
	const pillX = viewW > 0 ? clampCoord(rawPillX, BADGE_MARGIN, maxPillX) : Math.round(rawPillX);

	const offset = input.radius + (isCompact ? 12 : 13);
	const computePillY = (p: "above" | "below") => (p === "above" ? input.y - offset : input.y + offset) - pillH / 2;

	const topMargin = pillX < TOP_LEFT_ZONE_WIDTH ? TOP_LEFT_CLEARANCE : BADGE_MARGIN;
	const bottomLimit = viewH - BADGE_MARGIN;

	let rawPillY = computePillY(placement);

	if (viewH > 0) {
		if (placement === "above" && rawPillY < topMargin) {
			const flippedY = computePillY("below");
			if (flippedY + pillH <= bottomLimit || flippedY > rawPillY) {
				placement = "below";
				rawPillY = flippedY;
			}
		} else if (placement === "below" && rawPillY + pillH > bottomLimit) {
			const flippedY = computePillY("above");
			if (flippedY >= topMargin || flippedY < rawPillY) {
				placement = "above";
				rawPillY = flippedY;
			}
		}
	}

	const maxPillY = viewH > 0 ? Math.max(BADGE_MARGIN, viewH - pillH - BADGE_MARGIN) : rawPillY;
	const pillY = viewH > 0 ? clampCoord(rawPillY, BADGE_MARGIN, maxPillY) : Math.round(rawPillY);

	return buildBadgeBox(text, font, fontSize, placement, pillX, pillY, pillW, pillH);
}

export function rectsOverlap(a: ScreenRect, b: ScreenRect, pad = 0): boolean {
	return a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;
}

export function rectOverlapsCircle(rect: ScreenRect, node: NodeObstacle, pad = 0): boolean {
	const r = node.radius + pad;
	if (r <= 0) return false;
	const closestX = Math.max(rect.x, Math.min(node.x, rect.x + rect.w));
	const closestY = Math.max(rect.y, Math.min(node.y, rect.y + rect.h));
	const dx = node.x - closestX;
	const dy = node.y - closestY;
	return dx * dx + dy * dy < r * r;
}

function getPlacementOrder(preferred: BadgePlacement | undefined, x: number, viewportWidth: number): BadgePlacement[] {
	const outwardSide: BadgePlacement = viewportWidth > 0 && x < viewportWidth / 2 ? "left" : "right";
	const inwardSide: BadgePlacement = outwardSide === "left" ? "right" : "left";
	switch (preferred) {
		case "above":
			return ["above", "below", outwardSide, inwardSide];
		case "right":
			return ["right", "below", "above", "left"];
		case "left":
			return ["left", "below", "above", "right"];
		default:
			return ["below", "above", outwardSide, inwardSide];
	}
}

function isRectClear(
	rect: ScreenRect,
	viewportWidth: number,
	viewportHeight: number,
	obstacles: ReadonlyArray<NodeObstacle>,
	uiObstacles: ReadonlyArray<ScreenRect>,
	placedRects: ReadonlyArray<ScreenRect>,
): boolean {
	if (viewportWidth > 0 && (rect.x < BADGE_MARGIN || rect.x + rect.w > viewportWidth - BADGE_MARGIN)) {
		return false;
	}
	if (viewportHeight > 0 && (rect.y < BADGE_MARGIN || rect.y + rect.h > viewportHeight - BADGE_MARGIN)) {
		return false;
	}
	for (const ui of uiObstacles) {
		if (rectsOverlap(rect, ui, UI_OBSTACLE_CLEARANCE)) return false;
	}
	for (const node of obstacles) {
		if (rectOverlapsCircle(rect, node, NODE_CLEARANCE)) return false;
	}
	for (const placed of placedRects) {
		if (rectsOverlap(rect, placed, BADGE_GAP)) return false;
	}
	return true;
}

function measurePillBox(
	fullTitle: string,
	maxChars: number,
	isCompact: boolean,
	measureTextWidth: (text: string, font: string) => number,
) {
	const fontSize = isCompact ? 9.5 : 10.5;
	const font = `500 ${fontSize}px "Geist", system-ui, -apple-system, sans-serif`;
	const text = truncateExcerpt(fullTitle, maxChars);
	const textWidth = measureTextWidth(text, font);
	const padX = isCompact ? 6 : 7;
	const pillH = isCompact ? 17 : 19;
	const pillW = Math.ceil(textWidth + padX * 2);
	return { text, font, fontSize, pillW, pillH };
}

function tryPlaceBadge(
	item: BadgeLayoutItem,
	pill: { text: string; font: string; fontSize: number; pillW: number; pillH: number },
	isCompact: boolean,
	viewportWidth: number,
	viewportHeight: number,
	obstacles: ReadonlyArray<NodeObstacle>,
	uiObstacles: ReadonlyArray<ScreenRect>,
	placedRects: ReadonlyArray<ScreenRect>,
): PlacedBadge | null {
	const order = getPlacementOrder(item.preferredPlacement, item.x, viewportWidth);
	const baseGap = isCompact ? 6 : 7;
	const maxX =
		viewportWidth > 0 ? Math.max(BADGE_MARGIN, viewportWidth - pill.pillW - BADGE_MARGIN) : Number.POSITIVE_INFINITY;
	const maxY =
		viewportHeight > 0 ? Math.max(BADGE_MARGIN, viewportHeight - pill.pillH - BADGE_MARGIN) : Number.POSITIVE_INFINITY;
	const outwardDir = viewportWidth > 0 && item.x < viewportWidth / 2 ? -1 : 1;

	const testCandidate = (
		placement: BadgePlacement,
		rawX: number,
		rawY: number,
		nudged: boolean,
	): PlacedBadge | null => {
		const pillX = viewportWidth > 0 ? clampCoord(rawX, BADGE_MARGIN, maxX) : Math.round(rawX);
		const pillY = viewportHeight > 0 ? clampCoord(rawY, BADGE_MARGIN, maxY) : Math.round(rawY);
		const rect: ScreenRect = { x: pillX, y: pillY, w: pill.pillW, h: pill.pillH };
		if (!isRectClear(rect, viewportWidth, viewportHeight, obstacles, uiObstacles, placedRects)) {
			return null;
		}
		const closestX = Math.max(pillX, Math.min(item.x, pillX + pill.pillW));
		const closestY = Math.max(pillY, Math.min(item.y, pillY + pill.pillH));
		const distFromRim = Math.hypot(closestX - item.x, closestY - item.y) - item.radius;
		return {
			id: item.id,
			anchorX: item.x,
			anchorY: item.y,
			anchorRadius: item.radius,
			needsStem: nudged && distFromRim > baseGap + 6,
			...buildBadgeBox(pill.text, pill.font, pill.fontSize, placement, pillX, pillY, pill.pillW, pill.pillH),
		};
	};

	// Pass 1: snug cardinal positions around the node
	for (const placement of order) {
		const { rawX, rawY } = computeRawAnchor(item.x, item.y, item.radius, pill.pillW, pill.pillH, placement, baseGap);
		const hit = testCandidate(placement, rawX, rawY, false);
		if (hit) return hit;
	}

	// Pass 2: progressive nudges along tangent & radial outward axes
	const tangentSteps = [
		28 * outwardDir,
		-28 * outwardDir,
		56 * outwardDir,
		-56 * outwardDir,
		88 * outwardDir,
		-88 * outwardDir,
	];
	const liftSteps = [0, 14, 28];

	for (const lift of liftSteps) {
		for (const placement of order) {
			const { rawX, rawY } = computeRawAnchor(
				item.x,
				item.y,
				item.radius,
				pill.pillW,
				pill.pillH,
				placement,
				baseGap + lift,
			);
			if (lift > 0) {
				const lifted = testCandidate(placement, rawX, rawY, true);
				if (lifted) return lifted;
			}
			for (const shift of tangentSteps) {
				const candX = placement === "above" || placement === "below" ? rawX + shift : rawX;
				const candY = placement === "left" || placement === "right" ? rawY + shift * 0.5 : rawY;
				const shifted = testCandidate(placement, candX, candY, true);
				if (shifted) return shifted;
			}
		}
	}

	return null;
}

export function layoutBadges(
	items: ReadonlyArray<BadgeLayoutItem>,
	obstacles: ReadonlyArray<NodeObstacle>,
	options: BadgeLayoutOptions,
): PlacedBadge[] {
	if (items.length === 0) return [];
	const isCompact = options.labelSize <= COMPACT_LABEL_SIZE_THRESHOLD;
	const primaryMaxChars = isCompact ? 19 : 28;
	const fallbackMaxChars = isCompact ? 14 : 19;
	const uiObstacles = options.uiObstacles ?? [];

	const sorted = [...items].sort((a, b) => {
		if (b.priority !== a.priority) return b.priority - a.priority;
		return a.id.localeCompare(b.id);
	});

	const placed: PlacedBadge[] = [];
	const placedRects: ScreenRect[] = [];

	for (const item of sorted) {
		const trimmed = item.fullTitle.trim();
		if (!trimmed) continue;
		if (!Number.isFinite(item.x) || !Number.isFinite(item.y) || !Number.isFinite(item.radius)) continue;
		if (options.viewportWidth > 0 && (item.x + item.radius < 0 || item.x - item.radius > options.viewportWidth)) {
			continue;
		}
		if (options.viewportHeight > 0 && (item.y + item.radius < 0 || item.y - item.radius > options.viewportHeight)) {
			continue;
		}

		const primaryPill = measurePillBox(trimmed, primaryMaxChars, isCompact, options.measureTextWidth);
		let winner = tryPlaceBadge(
			item,
			primaryPill,
			isCompact,
			options.viewportWidth,
			options.viewportHeight,
			obstacles,
			uiObstacles,
			placedRects,
		);

		if (!winner && trimmed.length > fallbackMaxChars) {
			const compactPill = measurePillBox(trimmed, fallbackMaxChars, isCompact, options.measureTextWidth);
			winner = tryPlaceBadge(
				item,
				compactPill,
				isCompact,
				options.viewportWidth,
				options.viewportHeight,
				obstacles,
				uiObstacles,
				placedRects,
			);
		}

		if (winner) {
			placed.push(winner);
			placedRects.push({ x: winner.pillX, y: winner.pillY, w: winner.pillW, h: winner.pillH });
		}
	}

	return placed;
}

function traceRoundedRect(
	context: CanvasRenderingContext2D,
	x: number,
	y: number,
	width: number,
	height: number,
	radius: number,
): void {
	const r = Math.min(radius, width / 2, height / 2);
	context.beginPath();
	context.moveTo(x + r, y);
	context.lineTo(x + width - r, y);
	context.quadraticCurveTo(x + width, y, x + width, y + r);
	context.lineTo(x + width, y + height - r);
	context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
	context.lineTo(x + r, y + height);
	context.quadraticCurveTo(x, y + height, x, y + height - r);
	context.lineTo(x, y + r);
	context.quadraticCurveTo(x, y, x + r, y);
	context.closePath();
}

export function drawBadgePill(
	context: CanvasRenderingContext2D,
	badge: BadgeGeometry,
	stem?: { anchorX: number; anchorY: number; anchorRadius: number },
	theme?: Theme,
): void {
	const { badge: badgeColors } = getGraphThemePalette(theme);
	context.save();
	if (stem) {
		const targetX = Math.max(badge.pillX + 4, Math.min(stem.anchorX, badge.pillX + badge.pillW - 4));
		const targetY = Math.max(badge.pillY + 4, Math.min(stem.anchorY, badge.pillY + badge.pillH - 4));
		const dx = targetX - stem.anchorX;
		const dy = targetY - stem.anchorY;
		const dist = Math.hypot(dx, dy);
		if (dist > stem.anchorRadius + 4) {
			const startX = stem.anchorX + (dx / dist) * (stem.anchorRadius + 2);
			const startY = stem.anchorY + (dy / dist) * (stem.anchorRadius + 2);
			context.beginPath();
			context.moveTo(startX, startY);
			context.lineTo(targetX, targetY);
			context.strokeStyle = badgeColors.stem;
			context.lineWidth = 1;
			context.stroke();
		}
	}

	traceRoundedRect(context, badge.strokeX, badge.strokeY, badge.strokeW, badge.strokeH, 5);
	context.fillStyle = badgeColors.fill;
	context.fill();
	context.strokeStyle = badgeColors.border;
	context.lineWidth = 1;
	context.stroke();

	context.font = badge.font;
	context.textAlign = "center";
	context.textBaseline = "middle";
	context.fillStyle = badgeColors.text;
	context.fillText(badge.text, badge.textX, badge.textY);
	context.restore();
}

export function drawNodeNumberLabel(
	context: CanvasRenderingContext2D,
	// biome-ignore lint/suspicious/noExplicitAny: sigma node attrs are untyped
	data: any,
	// biome-ignore lint/suspicious/noExplicitAny: sigma settings type not exported
	settings: any,
): void {
	if (!data.label) return;

	const isThesis = data.nodeType === "thesis";
	const isDimmed = Boolean(data.labelDimmed);
	const label = data.label as string;
	const baseLabelSize = typeof settings.labelSize === "number" ? settings.labelSize : 12;
	const fontSize = isThesis ? baseLabelSize + 2 : baseLabelSize;
	const font = settings.labelFont;
	const weight = isThesis ? "700" : "600";
	const resolvedTheme = parseTheme(settings?.theme) ?? undefined;
	const { nodeLabel } = getGraphThemePalette(resolvedTheme);

	context.save();
	context.font = `${weight} ${fontSize}px ${font}`;
	context.textAlign = "center";
	context.textBaseline = "middle";
	context.strokeStyle = isDimmed ? nodeLabel.dimmedHalo : nodeLabel.halo;
	context.lineWidth = isDimmed ? Math.max(1.8, fontSize * 0.2) : Math.max(2.4, fontSize * 0.26);
	context.lineJoin = "round";
	context.strokeText(label, data.x, data.y);

	context.fillStyle = isDimmed ? nodeLabel.dimmedFill : nodeLabel.fill;
	context.fillText(label, data.x, data.y);
	context.restore();
}

export function drawLabel(
	context: CanvasRenderingContext2D,
	// biome-ignore lint/suspicious/noExplicitAny: sigma node attrs are untyped
	data: any,
	// biome-ignore lint/suspicious/noExplicitAny: sigma settings type not exported
	settings: any,
) {
	if (!data.label) return;

	drawNodeNumberLabel(context, data, settings);

	if (data.showTitleBadge && typeof data.fullTitle === "string" && data.fullTitle.trim().length > 0) {
		const baseLabelSize = typeof settings.labelSize === "number" ? settings.labelSize : 12;
		const resolvedTheme = parseTheme(settings?.theme) ?? undefined;
		const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
		const viewW = context.canvas.width > 0 ? context.canvas.width / dpr : context.canvas.clientWidth;
		const viewH = context.canvas.height > 0 ? context.canvas.height / dpr : context.canvas.clientHeight;
		const preferred =
			data.badgePlacement === "above" ||
			data.badgePlacement === "below" ||
			data.badgePlacement === "left" ||
			data.badgePlacement === "right"
				? data.badgePlacement
				: "below";
		const badge = computeBadgeGeometry({
			x: data.x,
			y: data.y,
			radius: typeof data.size === "number" ? data.size : 12,
			fullTitle: data.fullTitle,
			preferredPlacement: preferred,
			labelSize: baseLabelSize,
			viewportWidth: viewW,
			viewportHeight: viewH,
			measureTextWidth: (text, badgeFont) => measureCachedTextWidth(context, text, badgeFont),
		});

		drawBadgePill(context, badge, undefined, resolvedTheme);
	}
}
