import { describe, expect, it, vi } from "vitest";
import {
	clearTextWidthCache,
	computeBadgeGeometry,
	drawLabel,
	layoutBadges,
	rectOverlapsCircle,
	rectsOverlap,
	type ScreenRect,
} from "./labelRenderer";

const monospaceMeasure = (text: string, font: string) => {
	const charWidth = font.includes("9.5px") ? 5.5 : 6.2;
	return text.length * charWidth;
};

describe("computeBadgeGeometry", () => {
	it("clamps badges horizontally inside a 366px mobile viewport and centers text inside the clamped pill", () => {
		const leftBadge = computeBadgeGeometry({
			x: 16,
			y: 200,
			radius: 10,
			fullTitle: "OpenAI enterprise revenue growth accelerates",
			preferredPlacement: "below",
			labelSize: 10,
			viewportWidth: 366,
			viewportHeight: 520,
			measureTextWidth: monospaceMeasure,
		});

		expect(leftBadge.pillX).toBe(8);
		expect(leftBadge.pillX + leftBadge.pillW).toBeLessThanOrEqual(366 - 8);
		expect(leftBadge.textX).toBe(leftBadge.pillX + leftBadge.pillW / 2);
		expect(leftBadge.textX).not.toBe(16);
		expect(leftBadge.strokeX).toBe(leftBadge.pillX + 0.5);
		expect(leftBadge.strokeY).toBe(leftBadge.pillY + 0.5);

		const rightBadge = computeBadgeGeometry({
			x: 354,
			y: 200,
			radius: 10,
			fullTitle: "OpenAI enterprise revenue growth accelerates",
			preferredPlacement: "below",
			labelSize: 10,
			viewportWidth: 366,
			viewportHeight: 520,
			measureTextWidth: monospaceMeasure,
		});

		expect(rightBadge.pillX + rightBadge.pillW).toBeLessThanOrEqual(366 - 8);
		expect(rightBadge.pillX).toBeGreaterThanOrEqual(8);
		expect(rightBadge.textX).toBe(rightBadge.pillX + rightBadge.pillW / 2);
		expect(rightBadge.textX).not.toBe(354);
		expect(rightBadge.strokeX).toBe(rightBadge.pillX + 0.5);
	});

	it("flips preferred placement between below and above when near viewport edges or the top-left focus pill", () => {
		const bottomFlip = computeBadgeGeometry({
			x: 600,
			y: 505,
			radius: 12,
			fullTitle: "Margin compression warning",
			preferredPlacement: "below",
			labelSize: 12,
			viewportWidth: 1000,
			viewportHeight: 520,
			measureTextWidth: monospaceMeasure,
		});
		expect(bottomFlip.placement).toBe("above");
		expect(bottomFlip.pillY + bottomFlip.pillH).toBeLessThanOrEqual(520 - 8);

		const topRightFlip = computeBadgeGeometry({
			x: 820,
			y: 18,
			radius: 12,
			fullTitle: "Regulatory approval timeline",
			preferredPlacement: "above",
			labelSize: 12,
			viewportWidth: 1000,
			viewportHeight: 520,
			measureTextWidth: monospaceMeasure,
		});
		expect(topRightFlip.placement).toBe("below");
		expect(topRightFlip.pillY).toBeGreaterThanOrEqual(8);

		const topLeftFocusClearance = computeBadgeGeometry({
			x: 160,
			y: 58,
			radius: 12,
			fullTitle: "Top-left focus collision check",
			preferredPlacement: "above",
			labelSize: 12,
			viewportWidth: 1000,
			viewportHeight: 520,
			measureTextWidth: monospaceMeasure,
		});
		expect(topLeftFocusClearance.placement).toBe("below");
		expect(topLeftFocusClearance.pillY).toBeGreaterThan(58);

		const topRightNoClearanceFlip = computeBadgeGeometry({
			x: 820,
			y: 58,
			radius: 12,
			fullTitle: "Top-right stays above",
			preferredPlacement: "above",
			labelSize: 12,
			viewportWidth: 1000,
			viewportHeight: 520,
			measureTextWidth: monospaceMeasure,
		});
		expect(topRightNoClearanceFlip.placement).toBe("above");
	});

	it("shortens badge text and font size on compact viewports compared to desktop", () => {
		const longTitle = "Antitrust review could delay closing by eighteen months";
		const compact = computeBadgeGeometry({
			x: 183,
			y: 240,
			radius: 10,
			fullTitle: longTitle,
			preferredPlacement: "below",
			labelSize: 10,
			viewportWidth: 366,
			viewportHeight: 520,
			measureTextWidth: monospaceMeasure,
		});
		const desktop = computeBadgeGeometry({
			x: 500,
			y: 240,
			radius: 12,
			fullTitle: longTitle,
			preferredPlacement: "below",
			labelSize: 12,
			viewportWidth: 1000,
			viewportHeight: 600,
			measureTextWidth: monospaceMeasure,
		});

		expect(compact.fontSize).toBe(9.5);
		expect(compact.font).toContain("9.5px");
		expect(compact.text.length).toBeLessThanOrEqual(21);
		expect(compact.text.endsWith("…")).toBe(true);

		expect(desktop.fontSize).toBe(10.5);
		expect(desktop.font).toContain("10.5px");
		expect(desktop.text.length).toBeGreaterThan(compact.text.length);
		expect(desktop.text.length).toBeLessThanOrEqual(31);
	});
});

describe("drawLabel", () => {
	function makeMockContext(clientWidth: number, clientHeight: number) {
		const fillTextCalls: Array<{ text: string; x: number; y: number; fillStyle: string }> = [];
		const strokeTextCalls: Array<{ text: string; x: number; y: number; strokeStyle: string; lineWidth: number }> = [];
		const moveToCalls: Array<{ x: number; y: number }> = [];

		const ctx = {
			canvas: {
				clientWidth,
				clientHeight,
				width: clientWidth * 2,
				height: clientHeight * 2,
			},
			font: "",
			textAlign: "left",
			textBaseline: "alphabetic",
			strokeStyle: "",
			fillStyle: "",
			lineWidth: 1,
			lineJoin: "miter",
			save: vi.fn(),
			restore: vi.fn(),
			beginPath: vi.fn(),
			closePath: vi.fn(),
			moveTo: vi.fn((x: number, y: number) => moveToCalls.push({ x, y })),
			lineTo: vi.fn(),
			quadraticCurveTo: vi.fn(),
			fill: vi.fn(),
			stroke: vi.fn(),
			measureText: vi.fn((text: string) => ({ width: monospaceMeasure(text, ctx.font) })),
			strokeText: vi.fn((text: string, x: number, y: number) => {
				strokeTextCalls.push({ text, x, y, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth });
			}),
			fillText: vi.fn((text: string, x: number, y: number) => {
				fillTextCalls.push({ text, x, y, fillStyle: ctx.fillStyle });
			}),
		};

		return {
			ctx: ctx as unknown as CanvasRenderingContext2D,
			fillTextCalls,
			strokeTextCalls,
			moveToCalls,
		};
	}

	it("renders dimmed soft-cluster labels at accessible 75% opacity with a softer halo and active labels with strengthened halo", () => {
		const settings = { labelSize: 12, labelFont: "monospace" };

		const active = makeMockContext(900, 600);
		drawLabel(active.ctx, { label: "1", x: 100, y: 100, size: 12, nodeType: "finding" }, settings);
		expect(active.fillTextCalls[0].fillStyle).toBe("#ffffff");
		expect(active.strokeTextCalls[0].strokeStyle).toBe("rgba(8, 9, 14, 0.92)");
		expect(active.strokeTextCalls[0].lineWidth).toBeCloseTo(12 * 0.26);

		const dimmed = makeMockContext(900, 600);
		drawLabel(dimmed.ctx, { label: "3", x: 100, y: 100, size: 12, nodeType: "finding", labelDimmed: true }, settings);
		expect(dimmed.fillTextCalls[0].fillStyle).toBe("rgba(255, 255, 255, 0.75)");
		expect(dimmed.strokeTextCalls[0].strokeStyle).toBe("rgba(8, 9, 14, 0.78)");
		expect(dimmed.strokeTextCalls[0].lineWidth).toBeLessThan(active.strokeTextCalls[0].lineWidth);
	});

	it("draws title badges centered inside the clamped, half-pixel-aligned pill", () => {
		const mock = makeMockContext(366, 520);
		drawLabel(
			mock.ctx,
			{
				label: "7",
				x: 12,
				y: 200,
				size: 10,
				nodeType: "finding",
				showTitleBadge: true,
				fullTitle: "Long mobile badge title that would clip left",
				badgePlacement: "below",
			},
			{ labelSize: 10, labelFont: "monospace" },
		);

		expect(mock.fillTextCalls).toHaveLength(2);
		const badgeCall = mock.fillTextCalls[1];
		expect(badgeCall.x).toBeGreaterThan(12);
		expect(mock.moveToCalls[0].y % 1).toBeCloseTo(0.5);
	});

	it("derives viewport dimensions from canvas buffer width/height without reading clientWidth/clientHeight, falling back when buffer is zero", () => {
		clearTextWidthCache();
		const clientWidthGetter = vi.fn(() => 366);
		const clientHeightGetter = vi.fn(() => 520);

		const canvas = { width: 366, height: 520 } as Record<string, unknown>;
		Object.defineProperty(canvas, "clientWidth", { get: clientWidthGetter });
		Object.defineProperty(canvas, "clientHeight", { get: clientHeightGetter });

		const mock = makeMockContext(366, 520);
		(mock.ctx as unknown as { canvas: unknown }).canvas = canvas;

		drawLabel(
			mock.ctx,
			{
				label: "9",
				x: 356,
				y: 200,
				size: 10,
				nodeType: "finding",
				showTitleBadge: true,
				fullTitle: "Right-edge badge clamped via canvas width",
				badgePlacement: "below",
			},
			{ labelSize: 10, labelFont: "monospace" },
		);

		expect(clientWidthGetter).not.toHaveBeenCalled();
		expect(clientHeightGetter).not.toHaveBeenCalled();
		// Clamped inside 366px right edge instead of centering at x=356
		expect(mock.fillTextCalls[1].x).toBeLessThan(356);

		// Zero buffer dimensions fall back to clientWidth/clientHeight
		const zeroCanvas = { width: 0, height: 0 } as Record<string, unknown>;
		Object.defineProperty(zeroCanvas, "clientWidth", { get: clientWidthGetter });
		Object.defineProperty(zeroCanvas, "clientHeight", { get: clientHeightGetter });
		(mock.ctx as unknown as { canvas: unknown }).canvas = zeroCanvas;

		drawLabel(
			mock.ctx,
			{
				label: "9",
				x: 356,
				y: 200,
				size: 10,
				nodeType: "finding",
				showTitleBadge: true,
				fullTitle: "Fallback badge dimensions",
				badgePlacement: "below",
			},
			{ labelSize: 10, labelFont: "monospace" },
		);

		expect(clientWidthGetter).toHaveBeenCalledTimes(1);
		expect(clientHeightGetter).toHaveBeenCalledTimes(1);
	});

	it("caches measureText width per font and title and bounds cache size", () => {
		clearTextWidthCache();
		const mock = makeMockContext(800, 600);
		const measureSpy = mock.ctx.measureText as ReturnType<typeof vi.fn>;

		const nodeData = {
			label: "1",
			x: 200,
			y: 200,
			size: 12,
			nodeType: "finding",
			showTitleBadge: true,
			fullTitle: "Cached badge title",
			badgePlacement: "below",
		};

		drawLabel(mock.ctx, nodeData, { labelSize: 12, labelFont: "monospace" });
		drawLabel(mock.ctx, nodeData, { labelSize: 12, labelFont: "monospace" });
		expect(measureSpy).toHaveBeenCalledTimes(1);

		// Different badge font (compact labelSize <= 10) misses cache and measures separately
		drawLabel(mock.ctx, nodeData, { labelSize: 10, labelFont: "monospace" });
		expect(measureSpy).toHaveBeenCalledTimes(2);
		drawLabel(mock.ctx, nodeData, { labelSize: 10, labelFont: "monospace" });
		expect(measureSpy).toHaveBeenCalledTimes(2);

		// Exceeding 500 distinct titles clears cache cleanly so previously cached entry measures again
		for (let i = 0; i < 501; i++) {
			drawLabel(mock.ctx, { ...nodeData, fullTitle: `Unique title #${i}` }, { labelSize: 12, labelFont: "monospace" });
		}
		const callsBeforeRevisit = measureSpy.mock.calls.length;
		drawLabel(mock.ctx, nodeData, { labelSize: 12, labelFont: "monospace" });
		expect(measureSpy.mock.calls.length).toBe(callsBeforeRevisit + 1);
		clearTextWidthCache();
	});
});

describe("layoutBadges collision avoidance", () => {
	it("places adjacent search-matched nodes without overlapping other badges or visible node circles", () => {
		// Reproduce the dense #20 / #1 / #9 / #7 cluster from search mode on mobile 366x600
		const nodes = [
			{ id: "n20", x: 78, y: 390, radius: 13, title: "OpenAI Enterprise Customer Growth", priority: 20 },
			{ id: "n1", x: 115, y: 405, radius: 13, title: "OpenAI Revenue Discrepancies", priority: 21 },
			{ id: "n9", x: 128, y: 446, radius: 13, title: "OpenAI Financials and Valuation", priority: 20 },
			{ id: "n7", x: 170, y: 378, radius: 15, title: "OpenAI Revenue Growth and Projections", priority: 22 },
		];

		const obstacles = nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, radius: n.radius }));
		const items = nodes.map((n) => ({
			id: n.id,
			x: n.x,
			y: n.y,
			radius: n.radius,
			fullTitle: n.title,
			preferredPlacement: "below" as const,
			priority: n.priority,
		}));

		const zoomRect: ScreenRect = { x: 12, y: 432, w: 40, h: 156 };
		const placed = layoutBadges(items, obstacles, {
			labelSize: 10,
			viewportWidth: 366,
			viewportHeight: 600,
			uiObstacles: [zoomRect],
			measureTextWidth: monospaceMeasure,
		});

		expect(placed.length).toBeGreaterThanOrEqual(3);

		for (let i = 0; i < placed.length; i++) {
			const rectA: ScreenRect = {
				x: placed[i].pillX,
				y: placed[i].pillY,
				w: placed[i].pillW,
				h: placed[i].pillH,
			};
			expect(rectA.x).toBeGreaterThanOrEqual(8);
			expect(rectA.x + rectA.w).toBeLessThanOrEqual(366 - 8);
			expect(rectA.y).toBeGreaterThanOrEqual(8);
			expect(rectA.y + rectA.h).toBeLessThanOrEqual(600 - 8);
			expect(rectsOverlap(rectA, zoomRect, 0)).toBe(false);

			for (const obs of obstacles) {
				expect(rectOverlapsCircle(rectA, obs, 0)).toBe(false);
			}
			for (let j = i + 1; j < placed.length; j++) {
				const rectB: ScreenRect = {
					x: placed[j].pillX,
					y: placed[j].pillY,
					w: placed[j].pillW,
					h: placed[j].pillH,
				};
				expect(rectsOverlap(rectA, rectB, 0)).toBe(false);
			}
		}
	});

	it("prioritizes higher-priority badges and suppresses lower-priority collisions when space is exhausted", () => {
		const tightViewport = { width: 160, height: 84 };
		const obstacles = [
			{ id: "high", x: 80, y: 30, radius: 12 },
			{ id: "low", x: 84, y: 32, radius: 12 },
		];
		const placed = layoutBadges(
			[
				{
					id: "low",
					x: 84,
					y: 32,
					radius: 12,
					fullTitle: "Lower priority badge",
					preferredPlacement: "below",
					priority: 10,
				},
				{
					id: "high",
					x: 80,
					y: 30,
					radius: 12,
					fullTitle: "Top priority badge",
					preferredPlacement: "below",
					priority: 30,
				},
			],
			obstacles,
			{
				labelSize: 10,
				viewportWidth: tightViewport.width,
				viewportHeight: tightViewport.height,
				measureTextWidth: monospaceMeasure,
			},
		);

		// Only the higher-priority badge fits cleanly below the pair; the colliding lower-priority badge is suppressed.
		expect(placed.map((p) => p.id)).toEqual(["high"]);
		const rectA: ScreenRect = {
			x: placed[0].pillX,
			y: placed[0].pillY,
			w: placed[0].pillW,
			h: placed[0].pillH,
		};
		for (const obs of obstacles) {
			expect(rectOverlapsCircle(rectA, obs, 0)).toBe(false);
		}
	});

	it("respects left and right preferred placements when space permits and flips when clipped", () => {
		const rightBadge = computeBadgeGeometry({
			x: 200,
			y: 250,
			radius: 14,
			fullTitle: "Right side evidence",
			preferredPlacement: "right",
			labelSize: 12,
			viewportWidth: 700,
			viewportHeight: 500,
			measureTextWidth: monospaceMeasure,
		});
		expect(rightBadge.placement).toBe("right");
		expect(rightBadge.pillX).toBeGreaterThan(200 + 14);

		const flippedToLeft = computeBadgeGeometry({
			x: 670,
			y: 250,
			radius: 14,
			fullTitle: "Edge right side evidence",
			preferredPlacement: "right",
			labelSize: 12,
			viewportWidth: 700,
			viewportHeight: 500,
			measureTextWidth: monospaceMeasure,
		});
		expect(flippedToLeft.placement).toBe("left");
		expect(flippedToLeft.pillX + flippedToLeft.pillW).toBeLessThan(670 - 14);
	});

	it("culls off-screen and non-finite nodes so zoomed/panned views never clamp orphan badges onto viewport borders", () => {
		const onScreenEdge = {
			id: "visible-edge",
			x: 24,
			y: 120,
			radius: 12,
			fullTitle: "Visible edge finding",
			preferredPlacement: "below" as const,
			priority: 10,
		};
		const offScreenNodes = [
			{
				id: "off-left",
				x: -80,
				y: 120,
				radius: 14,
				fullTitle: "Off-screen left finding with higher priority",
				preferredPlacement: "below" as const,
				priority: 40,
			},
			{
				id: "off-right",
				x: 450,
				y: 120,
				radius: 14,
				fullTitle: "Off-screen right finding",
				preferredPlacement: "below" as const,
				priority: 35,
			},
			{
				id: "off-top",
				x: 180,
				y: -40,
				radius: 14,
				fullTitle: "Off-screen top finding",
				preferredPlacement: "above" as const,
				priority: 35,
			},
			{
				id: "off-bottom",
				x: 180,
				y: 560,
				radius: 14,
				fullTitle: "Off-screen bottom finding",
				preferredPlacement: "below" as const,
				priority: 35,
			},
			{
				id: "non-finite",
				x: Number.NaN,
				y: 100,
				radius: 12,
				fullTitle: "Broken coordinate finding",
				preferredPlacement: "below" as const,
				priority: 50,
			},
		];

		const placed = layoutBadges(
			[onScreenEdge, ...offScreenNodes],
			[{ id: "visible-edge", x: 24, y: 120, radius: 12 }],
			{
				labelSize: 10,
				viewportWidth: 366,
				viewportHeight: 500,
				measureTextWidth: monospaceMeasure,
			},
		);

		expect(placed.map((p) => p.id)).toEqual(["visible-edge"]);
		expect(placed[0].placement).toBe("below");
		expect(placed[0].needsStem).toBe(false);
	});
});
