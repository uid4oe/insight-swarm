import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Graph from "graphology";
import { describe, expect, it } from "vitest";
import { buildAgentMap, getAgentColor } from "../../lib/agents";
import type { TaskState } from "../../lib/types";
import {
	COMPACT_LABEL_SIZE,
	COMPACT_NODE_SCALE,
	computeGraphExtent,
	computeRadialBadgePlacement,
	computeRadialRingStartAngle,
	computeRadialThesisLayout,
	computeSafeFitCamera,
	DESKTOP_LABEL_SIZE,
	getEffectiveBBox,
	getStagePaddingForWidth,
	isCompactWidth,
	MAX_THESIS_FOCUS_RATIO,
	MIN_THESIS_FOCUS_RATIO,
	needsSigmaDisplayRefresh,
} from "./focusLayout";
import { buildGraph } from "./graphBuilder";
import {
	type BadgeLayoutItem,
	layoutBadges,
	type NodeObstacle,
	rectOverlapsCircle,
	rectsOverlap,
	type ScreenRect,
} from "./labelRenderer";

const monospaceMeasure = (text: string, font: string) => {
	const charWidth = font.includes("9.5px") ? 5.6 : 6.4;
	return text.length * charWidth;
};

// Mirrors Sigma v3's normalization + camera projection so tests verify actual viewport pixel geometry.
function getSigmaCorrectionRatio(
	viewport: { width: number; height: number },
	graphDims: { width: number; height: number },
): number {
	const viewportRatio = viewport.height / viewport.width;
	const graphRatio = graphDims.height / graphDims.width;
	if ((viewportRatio < 1 && graphRatio > 1) || (viewportRatio > 1 && graphRatio < 1)) {
		return 1;
	}
	return Math.min(Math.max(graphRatio, 1 / graphRatio), Math.max(1 / viewportRatio, viewportRatio));
}

function projectGraphNodes(
	graph: Graph,
	nodeIds: ReadonlyArray<string>,
	viewport: { width: number; height: number },
	camera: { x: number; y: number; ratio: number },
) {
	const extent = computeGraphExtent(graph);
	const spanX = extent.x[1] - extent.x[0];
	const spanY = extent.y[1] - extent.y[0];
	const normSpan = Math.max(spanX, spanY) || 1;
	const midX = (extent.x[0] + extent.x[1]) / 2;
	const midY = (extent.y[0] + extent.y[1]) / 2;

	const padding = getStagePaddingForWidth(viewport.width);
	const smallestDim = Math.min(viewport.width, viewport.height) - 2 * padding;
	const correction = getSigmaCorrectionRatio(viewport, { width: spanX || 1, height: spanY || 1 });
	const scaleAtRatio1 = smallestDim * correction;
	const scale = scaleAtRatio1 / camera.ratio;
	const sizeFactor = (isCompactWidth(viewport.width) ? COMPACT_NODE_SCALE : 1) / Math.sqrt(camera.ratio);

	return nodeIds.map((id) => {
		const attrs = graph.getNodeAttributes(id);
		const nx = 0.5 + ((attrs.x as number) - midX) / normSpan;
		const ny = 0.5 + ((attrs.y as number) - midY) / normSpan;
		const vx = viewport.width / 2 + (nx - camera.x) * scale;
		const vy = viewport.height / 2 - (ny - camera.y) * scale;
		const radius = (attrs.size as number) * sizeFactor;
		return {
			id,
			nx,
			ny,
			vx,
			vy,
			radius,
			attrs,
		};
	});
}

describe("focusLayout", () => {
	it("computes effective bbox directly from graph coordinates even when sigma.getBBox() resets to [0, 1]", () => {
		const graph = new Graph();
		graph.addNode("a", { x: -6500, y: -7000, size: 15 });
		graph.addNode("b", { x: 6200, y: 7400, size: 26 });

		// Simulate Sigma v3 right after setSettings() / scheduleRefresh(), where getBBox() returns [0, 1]
		const staleSigma = {
			getCustomBBox: () => null,
			getBBox: () => ({ x: [0, 1] as [number, number], y: [0, 1] as [number, number] }),
		};

		const bbox = getEffectiveBBox(staleSigma, graph);
		expect(bbox.x).toEqual([-6500, 6200]);
		expect(bbox.y).toEqual([-7000, 7400]);

		const radial = computeRadialThesisLayout(bbox, ["e1", "e2", "e3", "e4", "e5", "e6"]);
		expect(radial.ringRadius).toBeGreaterThan(3500);
		for (const pos of radial.evidencePlacements) {
			const dist = Math.hypot(pos.x - radial.centerX, pos.y - radial.centerY);
			expect(dist).toBeCloseTo(radial.ringRadius, 5);
		}
	});

	it("flags Sigma display refresh when needToProcess is set or cached 1x1 hidden dimensions diverge from the visible container", () => {
		expect(
			needsSigmaDisplayRefresh(
				{ needToProcess: false, getDimensions: () => ({ width: 1, height: 1 }) },
				{ offsetWidth: 366, offsetHeight: 590 },
			),
		).toBe(true);

		expect(
			needsSigmaDisplayRefresh(
				{ needToProcess: false, getDimensions: () => ({ width: 700, height: 670 }) },
				{ offsetWidth: 600, offsetHeight: 500 },
			),
		).toBe(true);

		expect(
			needsSigmaDisplayRefresh(
				{ needToProcess: true, getDimensions: () => ({ width: 700, height: 670 }) },
				{ offsetWidth: 700, offsetHeight: 670 },
			),
		).toBe(true);

		expect(
			needsSigmaDisplayRefresh(
				{ needToProcess: false, getDimensions: () => ({ width: 700, height: 670 }) },
				{ offsetWidth: 700, offsetHeight: 670 },
			),
		).toBe(false);

		// Hidden container (0x0) with already-processed Sigma does not trigger a redundant refresh
		expect(
			needsSigmaDisplayRefresh(
				{ needToProcess: false, getDimensions: () => ({ width: 1, height: 1 }) },
				{ offsetWidth: 0, offsetHeight: 0 },
			),
		).toBe(false);
	});

	it("prefers customBBox when valid (pinned replay mode)", () => {
		const graph = new Graph();
		graph.addNode("a", { x: 10, y: 20 });
		const custom = { x: [-4000, 4000] as [number, number], y: [-3000, 3000] as [number, number] };
		const sigma = { getCustomBBox: () => custom };
		expect(getEffectiveBBox(sigma, graph)).toEqual(custom);
	});

	it("never places any radial ring evidence node directly beneath the center thesis badge (-PI/2)", () => {
		for (let n = 1; n <= 12; n++) {
			const start = computeRadialRingStartAngle(n);
			for (let i = 0; i < n; i++) {
				const angle = start + (2 * Math.PI * i) / n;
				const sinA = Math.sin(angle);
				const cosA = Math.cos(angle);
				// Never sits at (cos = 0, sin = -1)
				expect(Math.hypot(cosA, sinA + 1)).toBeGreaterThan(0.25);
			}
		}

		expect(computeRadialBadgePlacement(Math.PI / 2)).toBe("above");
		expect(computeRadialBadgePlacement(-Math.PI / 3)).toBe("below");
		expect(computeRadialBadgePlacement(0)).toBe("right");
		expect(computeRadialBadgePlacement(Math.PI)).toBe("left");
	});

	it("frames every thesis across all 3 real demo runs with zero node/badge overlaps across Desktop, Laptop, Tablet, and Mobile", () => {
		const slugs = ["openai-acquisition", "spacex-investment", "stripe-ipo"] as const;
		const demoDir = resolve(process.cwd(), "frontend/public/demo-runs");
		// Graph canvas dimensions corresponding to 1440x900, 1280x720, 768x1024, and 390x844 viewports
		const viewports = [
			{ name: "desktop-1440", width: 700, height: 670, pillW: 440, pillH: 40 },
			{ name: "laptop-1280", width: 600, height: 500, pillW: 440, pillH: 40 },
			{ name: "tablet-768", width: 728, height: 790, pillW: 440, pillH: 40 },
			{ name: "mobile-390", width: 366, height: 600, pillW: 342, pillH: 76 },
		] as const;

		for (const slug of slugs) {
			const snapshot = JSON.parse(readFileSync(resolve(demoDir, slug, "snapshot.json"), "utf8")) as TaskState;
			const agentMap = buildAgentMap(snapshot.agentMeta);
			const findingIds = new Set(snapshot.findings.map((f) => f.id));

			for (const thesis of snapshot.theses) {
				const graph = buildGraph(snapshot.findings, snapshot.connections, snapshot.theses, (id) =>
					getAgentColor(id, agentMap),
				);
				const thesisNodeId = `thesis:${thesis.id}`;
				const evidenceIds = [...new Set(thesis.evidence.map((e) => e.finding_id).filter((id) => findingIds.has(id)))];
				const clusterIds = [thesisNodeId, ...evidenceIds];

				const baseBBox = computeGraphExtent(graph);
				const radial = computeRadialThesisLayout(baseBBox, evidenceIds);
				graph.mergeNodeAttributes(thesisNodeId, radial.thesisPlacement);
				for (const placement of radial.evidencePlacements) {
					graph.mergeNodeAttributes(placement.id, {
						x: placement.x,
						y: placement.y,
						badgePlacement: placement.badgePlacement,
					});
				}

				const postExtent = computeGraphExtent(graph);
				const spanX = postExtent.x[1] - postExtent.x[0];
				const spanY = postExtent.y[1] - postExtent.y[0];
				const normSpan = Math.max(spanX, spanY) || 1;
				const midX = (postExtent.x[0] + postExtent.x[1]) / 2;
				const midY = (postExtent.y[0] + postExtent.y[1]) / 2;

				let minX = Number.POSITIVE_INFINITY;
				let maxX = Number.NEGATIVE_INFINITY;
				let minY = Number.POSITIVE_INFINITY;
				let maxY = Number.NEGATIVE_INFINITY;
				let maxRadius = 16;
				for (const id of clusterIds) {
					const attrs = graph.getNodeAttributes(id);
					const nx = 0.5 + ((attrs.x as number) - midX) / normSpan;
					const ny = 0.5 + ((attrs.y as number) - midY) / normSpan;
					if (nx < minX) minX = nx;
					if (nx > maxX) maxX = nx;
					if (ny < minY) minY = ny;
					if (ny > maxY) maxY = ny;
					if ((attrs.size as number) > maxRadius) maxRadius = attrs.size as number;
				}

				for (const vp of viewports) {
					const padding = getStagePaddingForWidth(vp.width);
					const scaleAtRatio1 =
						(Math.min(vp.width, vp.height) - 2 * padding) *
						getSigmaCorrectionRatio(vp, { width: spanX || 1, height: spanY || 1 });
					const pillRect: ScreenRect = { x: 12, y: 12, w: Math.min(vp.pillW, vp.width - 24), h: vp.pillH };
					const zoomRect: ScreenRect = { x: 12, y: vp.height - 168, w: 40, h: 156 };

					const cam = computeSafeFitCamera({
						minX,
						maxX,
						minY,
						maxY,
						maxRadius: isCompactWidth(vp.width) ? maxRadius * COMPACT_NODE_SCALE : maxRadius,
						viewportWidth: vp.width,
						viewportHeight: vp.height,
						scaleAtRatio1,
						hasFocusPill: true,
						hasTitleBadges: true,
						focusPillBottom: pillRect.y + pillRect.h,
						minRatio: MIN_THESIS_FOCUS_RATIO,
						maxRatio: MAX_THESIS_FOCUS_RATIO,
						defaultRatio: 0.85,
					});

					const ratio = cam.ratio as number;
					expect(ratio).toBeGreaterThanOrEqual(MIN_THESIS_FOCUS_RATIO);
					expect(ratio).toBeLessThanOrEqual(MAX_THESIS_FOCUS_RATIO);

					const projected = projectGraphNodes(graph, clusterIds, vp, {
						x: cam.x as number,
						y: cam.y as number,
						ratio,
					});

					// 1. Zero pairwise node overlaps and every node stays inside viewport
					for (let i = 0; i < projected.length; i++) {
						const a = projected[i];
						expect(a.vx - a.radius, `${slug} ${thesis.id} ${vp.name} node ${a.id} left`).toBeGreaterThanOrEqual(4);
						expect(a.vx + a.radius, `${slug} ${thesis.id} ${vp.name} node ${a.id} right`).toBeLessThanOrEqual(
							vp.width - 4,
						);
						expect(a.vy - a.radius, `${slug} ${thesis.id} ${vp.name} node ${a.id} top`).toBeGreaterThanOrEqual(
							pillRect.y + pillRect.h,
						);
						expect(a.vy + a.radius, `${slug} ${thesis.id} ${vp.name} node ${a.id} bottom`).toBeLessThanOrEqual(
							vp.height - 4,
						);
						// Thesis diamond never explodes massive
						if (a.id === thesisNodeId) {
							expect(a.radius * 2).toBeLessThan(85);
						}

						for (let j = i + 1; j < projected.length; j++) {
							const b = projected[j];
							const distPx = Math.hypot(b.vx - a.vx, b.vy - a.vy);
							expect(distPx, `${slug} ${thesis.id} ${vp.name} overlap ${a.id} vs ${b.id}`).toBeGreaterThan(
								a.radius + b.radius + 12,
							);
						}
					}

					// 2. 100% of cluster title badges placed with 0 badge-badge, 0 badge-node, and 0 UI overlaps
					const obstacles: NodeObstacle[] = projected.map((p) => ({
						id: p.id,
						x: p.vx,
						y: p.vy,
						radius: p.radius,
					}));
					const badgeItems: BadgeLayoutItem[] = projected.map((p) => ({
						id: p.id,
						x: p.vx,
						y: p.vy,
						radius: p.radius,
						fullTitle: p.attrs.fullTitle as string,
						preferredPlacement: p.attrs.badgePlacement,
						priority: p.id === thesisNodeId ? 22 : 10 + (p.attrs.confidence as number),
					}));

					const placed = layoutBadges(badgeItems, obstacles, {
						labelSize: isCompactWidth(vp.width) ? COMPACT_LABEL_SIZE : DESKTOP_LABEL_SIZE,
						viewportWidth: vp.width,
						viewportHeight: vp.height,
						uiObstacles: [pillRect, zoomRect],
						measureTextWidth: monospaceMeasure,
					});

					expect(placed.length, `${slug} ${thesis.id} ${vp.name} placed all badges`).toBe(clusterIds.length);

					for (let i = 0; i < placed.length; i++) {
						const rectA: ScreenRect = {
							x: placed[i].pillX,
							y: placed[i].pillY,
							w: placed[i].pillW,
							h: placed[i].pillH,
						};
						expect(rectA.x).toBeGreaterThanOrEqual(8);
						expect(rectA.x + rectA.w).toBeLessThanOrEqual(vp.width - 8);
						expect(rectA.y).toBeGreaterThanOrEqual(8);
						expect(rectA.y + rectA.h).toBeLessThanOrEqual(vp.height - 8);
						expect(rectsOverlap(rectA, pillRect, 0)).toBe(false);
						expect(rectsOverlap(rectA, zoomRect, 0)).toBe(false);

						for (const obs of obstacles) {
							expect(
								rectOverlapsCircle(rectA, obs, 0),
								`${slug} ${thesis.id} ${vp.name} badge ${placed[i].id} hits node ${obs.id}`,
							).toBe(false);
						}

						for (let j = i + 1; j < placed.length; j++) {
							const rectB: ScreenRect = {
								x: placed[j].pillX,
								y: placed[j].pillY,
								w: placed[j].pillW,
								h: placed[j].pillH,
							};
							expect(
								rectsOverlap(rectA, rectB, 0),
								`${slug} ${thesis.id} ${vp.name} badge ${placed[i].id} hits ${placed[j].id}`,
							).toBe(false);
						}
					}
				}
			}
		}
	});
});
