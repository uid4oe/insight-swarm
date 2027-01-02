import Graph from "graphology";
import forceAtlas2 from "graphology-layout-forceatlas2";
import type { Theme } from "../../lib/theme";
import type { Connection, EvidenceItem, Finding, InvestmentThesis } from "../../lib/types";
import { getGraphThemePalette } from "./graphTheme";

export function hashString(input: string): number {
	let h = 2166136261;
	for (let i = 0; i < input.length; i++) {
		h ^= input.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

export function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const FA2_ITERATIONS = 800;
const FA2_SETTINGS = {
	gravity: 0.001,
	scalingRatio: 600,
	strongGravityMode: false,
	barnesHutOptimize: true,
	barnesHutTheta: 0.4,
	slowDown: 10,
	adjustSizes: true,
	linLogMode: true,
	outboundAttractionDistribution: true,
	edgeWeightInfluence: 1.5,
};

const LAYOUT_SCALE = 2.5;
const SPREAD_PASSES = 36;
const MIN_SPAN = 1000;
const VIEWPORT_REF_DIM = 300;
const MAX_LAYOUT_CACHE_ENTRIES = 8;

export const MIN_FINDING_SIZE = 9;
export const MAX_FINDING_SIZE = 17;
export const MIN_THESIS_SIZE = 20;
export const MAX_THESIS_SIZE = 28;

export type PositionMap = Map<string, { x: number; y: number }>;

export function getValidPinnedPosition(
	pinnedPositions: PositionMap | undefined,
	nodeId: string,
): { x: number; y: number } | undefined {
	const pos = pinnedPositions?.get(nodeId);
	if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return undefined;
	return pos;
}

const layoutCache = new Map<string, PositionMap>();

export function clearLayoutCache(): void {
	layoutCache.clear();
}

function computeLayoutCacheKey(graph: Graph): string {
	const nodes: string[] = [];
	graph.forEachNode((id, attrs) => {
		nodes.push(`${id}:${attrs.nodeType === "thesis" ? "T" : "F"}:${attrs.size}`);
	});
	nodes.sort();

	const edges: string[] = [];
	graph.forEachEdge((edgeKey, attrs) => {
		edges.push(`${edgeKey}:${attrs.weight ?? 1}`);
	});
	edges.sort();

	return `${nodes.join("\0")}\x01${edges.join("\0")}`;
}

function getCachedLayout(key: string): PositionMap | undefined {
	const cached = layoutCache.get(key);
	if (!cached) return undefined;
	layoutCache.delete(key);
	layoutCache.set(key, cached);
	return cached;
}

function setCachedLayout(key: string, positions: PositionMap): void {
	if (layoutCache.has(key)) {
		layoutCache.delete(key);
	} else if (layoutCache.size >= MAX_LAYOUT_CACHE_ENTRIES) {
		const oldestKey = layoutCache.keys().next().value;
		if (oldestKey !== undefined) layoutCache.delete(oldestKey);
	}
	layoutCache.set(key, positions);
}

export function connectionEdgeKey(fromId: string, toId: string, relationship: Connection["relationship"]): string {
	return `${fromId}->${toId}:${relationship}`;
}

export function evidenceEdgeKey(findingId: string, thesisId: string): string {
	return `evidence:${findingId}->thesis:${thesisId}`;
}

export function selectBestConnections(
	connections: ReadonlyArray<Connection>,
	hasNode: (id: string) => boolean,
): Map<string, Connection> {
	const best = new Map<string, Connection>();
	if (!Array.isArray(connections)) return best;
	for (const c of connections) {
		if (!hasNode(c.from_finding_id) || !hasNode(c.to_finding_id)) continue;
		const key = connectionEdgeKey(c.from_finding_id, c.to_finding_id, c.relationship);
		const prev = best.get(key);
		if (!prev || c.strength > prev.strength) {
			best.set(key, c);
		}
	}
	return best;
}

export function withAlpha(hex: string, alpha: number): string {
	if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
	const r = Number.parseInt(hex.slice(1, 3), 16);
	const g = Number.parseInt(hex.slice(3, 5), 16);
	const b = Number.parseInt(hex.slice(5, 7), 16);
	return `rgba(${r},${g},${b},${alpha})`;
}

export function clampConfidence(value: number): number {
	return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function computeFindingNodeSize(confidence: number): number {
	const clamped = clampConfidence(confidence);
	return MIN_FINDING_SIZE + clamped * (MAX_FINDING_SIZE - MIN_FINDING_SIZE);
}

export function computeThesisNodeSize(confidence: number): number {
	const clamped = clampConfidence(confidence);
	return MIN_THESIS_SIZE + clamped * (MAX_THESIS_SIZE - MIN_THESIS_SIZE);
}

export function computeMinPairDistance(
	a: { size: number; isThesis: boolean },
	b: { size: number; isThesis: boolean },
	span: number,
): number {
	const bothThesis = a.isThesis && b.isThesis;
	const radiusDist = (a.size + b.size) * (span / VIEWPORT_REF_DIM);
	const roleDist = bothThesis ? span * 0.22 : a.isThesis || b.isThesis ? span * 0.14 : span * 0.095;
	return Math.max(radiusDist, roleDist);
}

export function computeGraphSpan(nodes: ReadonlyArray<{ x: number; y: number }>): number {
	if (nodes.length === 0) return MIN_SPAN;
	let minX = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const n of nodes) {
		if (n.x < minX) minX = n.x;
		if (n.x > maxX) maxX = n.x;
		if (n.y < minY) minY = n.y;
		if (n.y > maxY) maxY = n.y;
	}
	return Math.max(maxX - minX, maxY - minY, MIN_SPAN);
}

export function buildConnectionEdgeAttrs(c: Connection, findingMap: Map<string, Finding>, theme: Theme = "dark") {
	const palette = getGraphThemePalette(theme);
	const isContradicts = c.relationship === "contradicts";
	const fromF = findingMap.get(c.from_finding_id);
	const toF = findingMap.get(c.to_finding_id);
	const isCrossAgent = Boolean(fromF && toF && fromF.agent_id !== toF.agent_id);
	const baseSize = isContradicts ? (isCrossAgent ? 2.2 : 1.85) : isCrossAgent ? 1.5 : 1.15;
	const rawColor = palette.relationships[c.relationship] ?? palette.defaultNode;
	const edgeAlpha = isContradicts
		? isCrossAgent
			? palette.edgeAlpha.contradictsCross
			: palette.edgeAlpha.contradictsSame
		: isCrossAgent
			? palette.edgeAlpha.crossAgent
			: palette.edgeAlpha.sameAgent;

	return {
		size: baseSize,
		color: withAlpha(rawColor, edgeAlpha),
		type: "arrow",
		relationship: c.relationship,
		reasoning: c.reasoning,
		strength: c.strength,
		createdBy: c.created_by,
		round: c.round,
		isContradicts,
		isCrossAgent,
		isEvidenceEdge: false,
		zIndex: isContradicts ? 2 : isCrossAgent ? 1 : 0,
		weight: isContradicts ? 0.2 : c.strength * 0.6,
	};
}

export function buildEvidenceEdgeAttrs(
	evidence: EvidenceItem,
	sourceFinding: Finding | undefined,
	agentColorFn: (agentId: string) => string,
	theme: Theme = "dark",
) {
	const palette = getGraphThemePalette(theme);
	const rawColor = sourceFinding ? agentColorFn(sourceFinding.agent_id) : palette.relationships.supports;
	const size = evidence.relevance === "primary" ? 1.7 : evidence.relevance === "supporting" ? 1.3 : 1.0;
	const alpha =
		evidence.relevance === "primary"
			? palette.edgeAlpha.evidencePrimary
			: evidence.relevance === "supporting"
				? palette.edgeAlpha.evidenceSupporting
				: palette.edgeAlpha.evidenceContextual;

	return {
		size,
		color: withAlpha(rawColor, alpha),
		type: "arrow",
		isEvidenceEdge: true,
		relevance: evidence.relevance,
		zIndex: 0,
		weight: 1.5,
	};
}

export interface RepelNodesOptions {
	passes: number;
	pinnedPositions?: PositionMap;
	scale?: number;
	rand?: () => number;
}

export function repelNodes(graph: Graph, options: RepelNodesOptions): void {
	const { passes, pinnedPositions, scale } = options;
	const nodes: { id: string; x: number; y: number; size: number; isThesis: boolean; isPinned: boolean }[] = [];
	graph.forEachNode((id, attrs) => {
		nodes.push({
			id,
			x: Number.isFinite(attrs.x) ? attrs.x : 0,
			y: Number.isFinite(attrs.y) ? attrs.y : 0,
			size: typeof attrs.size === "number" ? attrs.size : MIN_FINDING_SIZE,
			isThesis: attrs.nodeType === "thesis",
			isPinned: getValidPinnedPosition(pinnedPositions, id) !== undefined,
		});
	});
	if (nodes.length < 2) return;

	const rand =
		options.rand ??
		mulberry32(
			hashString(
				nodes
					.map((n) => n.id)
					.sort()
					.join("|"),
			),
		);

	if (scale !== undefined && scale !== 1) {
		let cx = 0;
		let cy = 0;
		for (const n of nodes) {
			cx += n.x;
			cy += n.y;
		}
		cx /= nodes.length;
		cy /= nodes.length;
		for (const n of nodes) {
			if (!n.isPinned) {
				n.x = cx + (n.x - cx) * scale;
				n.y = cy + (n.y - cy) * scale;
			}
		}
	}

	for (let pass = 0; pass < passes; pass++) {
		const span = computeGraphSpan(nodes);
		let moved = false;

		for (let i = 0; i < nodes.length; i++) {
			const a = nodes[i];
			for (let j = i + 1; j < nodes.length; j++) {
				const b = nodes[j];
				if (a.isPinned && b.isPinned) continue;
				const dx = b.x - a.x;
				const dy = b.y - a.y;
				const distSq = dx * dx + dy * dy;
				const minDist = computeMinPairDistance(a, b, span);
				if (distSq >= minDist * minDist) continue;

				if (distSq > 0) {
					const dist = Math.sqrt(distSq);
					if (dist < minDist) {
						const push = minDist - dist;
						const nx = dx / dist;
						const ny = dy / dist;
						const bothThesis = a.isThesis && b.isThesis;
						const aWeight = a.isPinned
							? 0
							: b.isPinned
								? 1
								: bothThesis
									? 0.5
									: a.isThesis
										? 0.2
										: b.isThesis
											? 0.8
											: 0.5;
						const bWeight = b.isPinned ? 0 : a.isPinned ? 1 : 1 - aWeight;
						a.x -= nx * push * aWeight;
						a.y -= ny * push * aWeight;
						b.x += nx * push * bWeight;
						b.y += ny * push * bWeight;
						moved = true;
					}
				} else {
					const angle = rand() * Math.PI * 2;
					if (!a.isPinned && !b.isPinned) {
						a.x += Math.cos(angle) * minDist * 0.5;
						a.y += Math.sin(angle) * minDist * 0.5;
						b.x -= Math.cos(angle) * minDist * 0.5;
						b.y -= Math.sin(angle) * minDist * 0.5;
						moved = true;
					} else if (!a.isPinned) {
						a.x += Math.cos(angle) * minDist;
						a.y += Math.sin(angle) * minDist;
						moved = true;
					} else if (!b.isPinned) {
						b.x += Math.cos(angle) * minDist;
						b.y += Math.sin(angle) * minDist;
						moved = true;
					}
				}
			}
		}

		if (!moved) break;
	}

	for (const n of nodes) {
		if (!n.isPinned) {
			graph.setNodeAttribute(n.id, "x", n.x);
			graph.setNodeAttribute(n.id, "y", n.y);
		}
	}
}

function circlePosition(
	index: number,
	total: number,
	cx: number,
	cy: number,
	radius: number,
	startAngle = -Math.PI / 2,
): { x: number; y: number } {
	const angle = startAngle + (2 * Math.PI * index) / Math.max(total, 1);
	return { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius };
}

function seedPositions(graph: Graph, findings: Finding[], theses: InvestmentThesis[]): void {
	const findingToTheses = new Map<string, string[]>();
	for (const thesis of theses) {
		for (const e of thesis.evidence ?? []) {
			const arr = findingToTheses.get(e.finding_id) ?? [];
			arr.push(`thesis:${thesis.id}`);
			findingToTheses.set(e.finding_id, arr);
		}
	}

	const THESIS_SPREAD = 2000;
	const thesisPositions = new Map<string, { x: number; y: number }>();
	for (let i = 0; i < theses.length; i++) {
		const nodeId = `thesis:${theses[i].id}`;
		const pos = circlePosition(i, theses.length, 0, 0, theses.length === 1 ? 0 : THESIS_SPREAD);
		thesisPositions.set(nodeId, pos);
		if (graph.hasNode(nodeId)) {
			graph.setNodeAttribute(nodeId, "x", pos.x);
			graph.setNodeAttribute(nodeId, "y", pos.y);
		}
	}

	for (const f of findings) {
		if (!graph.hasNode(f.id)) continue;
		const nodeRand = mulberry32(hashString(f.id));
		const linkedTheses = findingToTheses.get(f.id);
		if (linkedTheses && linkedTheses.length > 0) {
			let cx = 0;
			let cy = 0;
			for (const tId of linkedTheses) {
				const tp = thesisPositions.get(tId) ?? { x: 0, y: 0 };
				cx += tp.x;
				cy += tp.y;
			}
			cx /= linkedTheses.length;
			cy /= linkedTheses.length;
			const jitter = 450 + nodeRand() * 500;
			const angle = nodeRand() * Math.PI * 2;
			graph.setNodeAttribute(f.id, "x", cx + Math.cos(angle) * jitter);
			graph.setNodeAttribute(f.id, "y", cy + Math.sin(angle) * jitter);
		} else {
			const angle = nodeRand() * Math.PI * 2;
			const r = 1800 + nodeRand() * 800;
			graph.setNodeAttribute(f.id, "x", Math.cos(angle) * r);
			graph.setNodeAttribute(f.id, "y", Math.sin(angle) * r);
		}
	}
}

export function buildGraph(
	findings: Finding[],
	connections: Connection[],
	theses: InvestmentThesis[],
	agentColorFn: (agentId: string) => string,
	pinnedPositions?: PositionMap,
	findingIndexMap?: Map<string, number>,
	thesisIndexMap?: Map<string, number>,
	theme: Theme = "dark",
): Graph {
	const palette = getGraphThemePalette(theme);
	const graph = new Graph({ multi: true, type: "directed" });
	const safeFindings = Array.isArray(findings) ? findings : [];
	const safeConnections = Array.isArray(connections) ? connections : [];
	const safeTheses = Array.isArray(theses) ? theses : [];
	const nodeIds = new Set<string>();
	const findingMap = new Map<string, Finding>();
	for (const f of safeFindings) findingMap.set(f.id, f);

	let nodeIndex = 1;
	for (const f of safeFindings) {
		const clamped = clampConfidence(f.confidence);
		const findingSize = computeFindingNodeSize(clamped);
		const pinned = getValidPinnedPosition(pinnedPositions, f.id);
		const refs = Array.isArray(f.references) ? f.references : [];
		const tags = Array.isArray(f.tags) ? f.tags : [];

		if (graph.hasNode(f.id)) {
			graph.mergeNodeAttributes(f.id, {
				x: pinned?.x ?? graph.getNodeAttribute(f.id, "x"),
				y: pinned?.y ?? graph.getNodeAttribute(f.id, "y"),
				size: findingSize,
				color: agentColorFn(f.agent_id),
				agentId: f.agent_id,
				confidence: clamped,
				category: f.category,
				fullTitle: f.title,
				refCount: refs.length,
				round: f.round,
				description: f.description,
				tags,
			});
			continue;
		}

		const label = String(findingIndexMap?.get(f.id) ?? nodeIndex);
		nodeIndex++;

		graph.addNode(f.id, {
			x: pinned?.x ?? 0,
			y: pinned?.y ?? 0,
			size: findingSize,
			color: agentColorFn(f.agent_id),
			label,
			type: "circle",
			nodeType: "finding",
			agentId: f.agent_id,
			confidence: clamped,
			category: f.category,
			fullTitle: f.title,
			refCount: refs.length,
			round: f.round,
			description: f.description,
			tags,
		});
		nodeIds.add(f.id);
	}

	const bestConnections = selectBestConnections(safeConnections, (id) => nodeIds.has(id));
	for (const [edgeKey, c] of bestConnections) {
		graph.addEdgeWithKey(edgeKey, c.from_finding_id, c.to_finding_id, buildConnectionEdgeAttrs(c, findingMap, theme));
	}

	for (let i = 0; i < safeTheses.length; i++) {
		const thesis = safeTheses[i];
		const thesisNodeId = `thesis:${thesis.id}`;
		const evidence = Array.isArray(thesis.evidence) ? thesis.evidence : [];
		const votes = Array.isArray(thesis.votes) ? thesis.votes : [];

		const agents = new Set<string>();
		for (const e of evidence) {
			const f = findingMap.get(e.finding_id);
			if (f) agents.add(f.agent_id);
		}
		const emergence = agents.size;
		const isHighEmergence = emergence >= 3;

		const clampedConf = clampConfidence(thesis.confidence);
		const size = computeThesisNodeSize(clampedConf);

		let supportVotes = 0;
		let challengeVotes = 0;
		for (const v of votes) {
			if (v.vote === "support") supportVotes++;
			else challengeVotes++;
		}
		const evidenceAgentIds = [...new Set(evidence.map((e) => findingMap.get(e.finding_id)?.agent_id).filter(Boolean))];
		const pinned = getValidPinnedPosition(pinnedPositions, thesisNodeId);
		const thesisAttrs = {
			x: pinned?.x ?? 0,
			y: pinned?.y ?? 0,
			size,
			color: isHighEmergence ? palette.thesisHighEmergenceNode : palette.thesisNode,
			label: `T${thesisIndexMap?.get(thesis.id) ?? i + 1}`,
			type: "diamond",
			nodeType: "thesis",
			emergence,
			confidence: clampedConf,
			fullTitle: thesis.title,
			evidenceCount: evidence.length,
			voteCount: votes.length,
			status: thesis.status,
			description: thesis.thesis,
			supportVotes,
			challengeVotes,
			evidenceAgentIds,
		};

		if (graph.hasNode(thesisNodeId)) {
			graph.mergeNodeAttributes(thesisNodeId, {
				...thesisAttrs,
				x: pinned?.x ?? graph.getNodeAttribute(thesisNodeId, "x"),
				y: pinned?.y ?? graph.getNodeAttribute(thesisNodeId, "y"),
				label: graph.getNodeAttribute(thesisNodeId, "label"),
			});
		} else {
			graph.addNode(thesisNodeId, thesisAttrs);
			nodeIds.add(thesisNodeId);
		}

		for (const e of evidence) {
			if (!nodeIds.has(e.finding_id)) continue;
			const edgeKey = evidenceEdgeKey(e.finding_id, thesis.id);
			if (graph.hasEdge(edgeKey)) continue;

			const sourceFinding = findingMap.get(e.finding_id);
			graph.addEdgeWithKey(
				edgeKey,
				e.finding_id,
				thesisNodeId,
				buildEvidenceEdgeAttrs(e, sourceFinding, agentColorFn, theme),
			);
		}
	}

	if (graph.order > 0) {
		if (!pinnedPositions) {
			const cacheKey = computeLayoutCacheKey(graph);
			const cached = getCachedLayout(cacheKey);
			if (cached) {
				for (const [id, pos] of cached) {
					if (graph.hasNode(id)) {
						graph.setNodeAttribute(id, "x", pos.x);
						graph.setNodeAttribute(id, "y", pos.y);
					}
				}
			} else {
				seedPositions(graph, safeFindings, safeTheses);
				forceAtlas2.assign(graph, { iterations: FA2_ITERATIONS, settings: FA2_SETTINGS });
				const layoutSeed = hashString([...nodeIds].sort().join("|"));
				repelNodes(graph, { passes: SPREAD_PASSES, scale: LAYOUT_SCALE, rand: mulberry32(layoutSeed) });
				const positions: PositionMap = new Map();
				graph.forEachNode((id, attrs) => {
					positions.set(id, { x: attrs.x, y: attrs.y });
				});
				setCachedLayout(cacheKey, positions);
			}
		} else {
			const allPinned = [...nodeIds].every((id) => getValidPinnedPosition(pinnedPositions, id) !== undefined);
			if (!allPinned) {
				seedPositions(graph, safeFindings, safeTheses);
				for (const [id] of pinnedPositions) {
					const pos = getValidPinnedPosition(pinnedPositions, id);
					if (pos && graph.hasNode(id)) {
						graph.setNodeAttribute(id, "x", pos.x);
						graph.setNodeAttribute(id, "y", pos.y);
					}
				}
				forceAtlas2.assign(graph, { iterations: FA2_ITERATIONS, settings: FA2_SETTINGS });
				const layoutSeed = hashString([...nodeIds].sort().join("|"));
				repelNodes(graph, { passes: SPREAD_PASSES, scale: LAYOUT_SCALE, rand: mulberry32(layoutSeed) });
				for (const [id] of pinnedPositions) {
					const pos = getValidPinnedPosition(pinnedPositions, id);
					if (pos && graph.hasNode(id)) {
						graph.setNodeAttribute(id, "x", pos.x);
						graph.setNodeAttribute(id, "y", pos.y);
					}
				}
			}
		}
	}

	return graph;
}

export function computePinnedPositions(
	findings: Finding[],
	connections: Connection[],
	theses: InvestmentThesis[],
	agentColorFn: (agentId: string) => string,
): PositionMap {
	const fullGraph = buildGraph(findings, connections, theses, agentColorFn);
	const positions: PositionMap = new Map();
	fullGraph.forEachNode((id, attrs) => {
		positions.set(id, { x: attrs.x, y: attrs.y });
	});
	return positions;
}
