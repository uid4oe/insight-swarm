import { truncateExcerpt } from "../../lib/format";

const BADGE_MARGIN = 8;
const TOP_LEFT_CLEARANCE = 48;
const TOP_LEFT_ZONE_WIDTH = 460;
const COMPACT_LABEL_SIZE_THRESHOLD = 10;
const MAX_MEASURE_CACHE_ENTRIES = 500;

const textWidthCache = new Map<string, number>();

export function clearTextWidthCache(): void {
	textWidthCache.clear();
}

function measureCachedTextWidth(context: CanvasRenderingContext2D, text: string, badgeFont: string): number {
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

export type BadgePlacement = "above" | "below";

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
	const rawPillX = input.x - pillW / 2;
	const maxPillX = viewW > 0 ? Math.max(BADGE_MARGIN, viewW - pillW - BADGE_MARGIN) : rawPillX;
	const clampedPillX = viewW > 0 ? Math.max(BADGE_MARGIN, Math.min(rawPillX, maxPillX)) : rawPillX;
	const pillX =
		viewW > 0 ? Math.max(BADGE_MARGIN, Math.min(Math.round(clampedPillX), Math.floor(maxPillX))) : Math.round(rawPillX);

	const offset = input.radius + (isCompact ? 12 : 13);
	const computePillY = (p: BadgePlacement) => (p === "above" ? input.y - offset : input.y + offset) - pillH / 2;

	const topMargin = pillX < TOP_LEFT_ZONE_WIDTH ? TOP_LEFT_CLEARANCE : BADGE_MARGIN;
	const bottomLimit = viewH - BADGE_MARGIN;

	let placement: BadgePlacement = input.preferredPlacement ?? "below";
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
	const clampedPillY = viewH > 0 ? Math.max(BADGE_MARGIN, Math.min(rawPillY, maxPillY)) : rawPillY;
	const pillY =
		viewH > 0 ? Math.max(BADGE_MARGIN, Math.min(Math.round(clampedPillY), Math.floor(maxPillY))) : Math.round(rawPillY);

	const strokeX = pillX + 0.5;
	const strokeY = pillY + 0.5;
	const strokeW = Math.max(1, pillW - 1);
	const strokeH = Math.max(1, pillH - 1);

	return {
		text,
		font,
		fontSize,
		placement,
		pillX,
		pillY,
		pillW,
		pillH,
		strokeX,
		strokeY,
		strokeW,
		strokeH,
		textX: pillX + pillW / 2,
		textY: pillY + pillH / 2,
	};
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

export function drawLabel(
	context: CanvasRenderingContext2D,
	// biome-ignore lint/suspicious/noExplicitAny: sigma node attrs are untyped
	data: any,
	// biome-ignore lint/suspicious/noExplicitAny: sigma settings type not exported
	settings: any,
) {
	if (!data.label) return;

	const isThesis = data.nodeType === "thesis";
	const isDimmed = Boolean(data.labelDimmed);
	const label = data.label as string;
	const baseLabelSize = typeof settings.labelSize === "number" ? settings.labelSize : 12;
	const fontSize = isThesis ? baseLabelSize + 2 : baseLabelSize;
	const font = settings.labelFont;
	const weight = isThesis ? "700" : "600";

	context.save();
	context.font = `${weight} ${fontSize}px ${font}`;
	context.textAlign = "center";
	context.textBaseline = "middle";
	context.strokeStyle = isDimmed ? "rgba(8, 9, 14, 0.78)" : "rgba(8, 9, 14, 0.92)";
	context.lineWidth = isDimmed ? Math.max(1.8, fontSize * 0.2) : Math.max(2.4, fontSize * 0.26);
	context.lineJoin = "round";
	context.strokeText(label, data.x, data.y);

	context.fillStyle = isDimmed ? "rgba(255, 255, 255, 0.75)" : "#ffffff";
	context.fillText(label, data.x, data.y);

	if (data.showTitleBadge && typeof data.fullTitle === "string" && data.fullTitle.trim().length > 0) {
		const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
		const viewW = context.canvas.width > 0 ? context.canvas.width / dpr : context.canvas.clientWidth;
		const viewH = context.canvas.height > 0 ? context.canvas.height / dpr : context.canvas.clientHeight;
		const badge = computeBadgeGeometry({
			x: data.x,
			y: data.y,
			radius: typeof data.size === "number" ? data.size : 12,
			fullTitle: data.fullTitle,
			preferredPlacement: data.badgePlacement === "above" ? "above" : "below",
			labelSize: baseLabelSize,
			viewportWidth: viewW,
			viewportHeight: viewH,
			measureTextWidth: (text, badgeFont) => measureCachedTextWidth(context, text, badgeFont),
		});

		traceRoundedRect(context, badge.strokeX, badge.strokeY, badge.strokeW, badge.strokeH, 5);
		context.fillStyle = "rgba(10, 11, 18, 0.92)";
		context.fill();
		context.strokeStyle = "rgba(255, 255, 255, 0.16)";
		context.lineWidth = 1;
		context.stroke();

		context.font = badge.font;
		context.fillStyle = "rgba(244, 244, 248, 0.96)";
		context.fillText(badge.text, badge.textX, badge.textY);
	}

	context.restore();
}
