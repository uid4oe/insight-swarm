import { describe, expect, it, vi } from "vitest";
import { clearTextWidthCache, computeBadgeGeometry, drawLabel } from "./labelRenderer";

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
