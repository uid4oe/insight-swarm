import type Graph from "graphology";
import { GRAPH_COLORS } from "../../lib/constants";
import type { Connection, Finding, InvestmentThesis } from "../../lib/types";
import {
	buildConnectionEdgeAttrs,
	buildEvidenceEdgeAttrs,
	clampConfidence,
	computeFindingNodeSize,
	computeThesisNodeSize,
	evidenceEdgeKey,
	getValidPinnedPosition,
	hashString,
	mulberry32,
	type PositionMap,
	repelNodes,
	selectBestConnections,
} from "./graphBuilder";

const MERGE_SPREAD_PASSES = 16;

function shallowAttrEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) {
			if (!Object.is(a[i], b[i])) return false;
		}
		return true;
	}
	return false;
}

function diffAttributes(
	current: Record<string, unknown>,
	next: Record<string, unknown>,
): Record<string, unknown> | null {
	let changed: Record<string, unknown> | null = null;
	for (const key in next) {
		if (!Object.hasOwn(next, key)) continue;
		const nextVal = next[key];
		if (!shallowAttrEqual(current[key], nextVal)) {
			if (!changed) changed = {};
			changed[key] = nextVal;
		}
	}
	return changed;
}

function mergeNodeAttributesIfChanged(graph: Graph, nodeId: string, attrs: Record<string, unknown>): void {
	const changed = diffAttributes(graph.getNodeAttributes(nodeId), attrs);
	if (changed) {
		graph.mergeNodeAttributes(nodeId, changed);
	}
}

function mergeEdgeAttributesIfChanged(graph: Graph, edgeKey: string, attrs: Record<string, unknown>): void {
	const changed = diffAttributes(graph.getEdgeAttributes(edgeKey), attrs);
	if (changed) {
		graph.mergeEdgeAttributes(edgeKey, changed);
	}
}

export function mergeGraph(
	existing: Graph,
	findings: Finding[],
	connections: Connection[],
	theses: InvestmentThesis[],
	agentColorFn: (agentId: string) => string,
	pinnedPositions?: PositionMap,
	findingIndexMap?: Map<string, number>,
	thesisIndexMap?: Map<string, number>,
): { added: string[]; removed: string[] } {
	const added: string[] = [];
	const removed: string[] = [];
	const safeFindings = Array.isArray(findings) ? findings : [];
	const safeConnections = Array.isArray(connections) ? connections : [];
	const safeTheses = Array.isArray(theses) ? theses : [];

	const findingMap = new Map<string, Finding>();
	for (const f of safeFindings) findingMap.set(f.id, f);

	const expectedNodes = new Set<string>();
	for (const f of safeFindings) expectedNodes.add(f.id);
	for (const t of safeTheses) expectedNodes.add(`thesis:${t.id}`);

	const bestConnections = selectBestConnections(safeConnections, (id) => findingMap.has(id));
	const expectedEdges = new Set<string>(bestConnections.keys());
	for (const t of safeTheses) {
		for (const e of Array.isArray(t.evidence) ? t.evidence : []) {
			if (findingMap.has(e.finding_id)) expectedEdges.add(evidenceEdgeKey(e.finding_id, t.id));
		}
	}

	const nodesToRemove: string[] = [];
	existing.forEachNode((node) => {
		if (!expectedNodes.has(node)) nodesToRemove.push(node);
	});
	for (const node of nodesToRemove) {
		existing.dropNode(node);
		removed.push(node);
	}

	let unpinnedAdded = false;

	for (let fi = 0; fi < safeFindings.length; fi++) {
		const f = safeFindings[fi];
		const clamped = clampConfidence(f.confidence);
		const findingSize = computeFindingNodeSize(clamped);
		const findingLabel = String(findingIndexMap?.get(f.id) ?? fi + 1);
		const pinned = getValidPinnedPosition(pinnedPositions, f.id);
		const refs = Array.isArray(f.references) ? f.references : [];
		const tags = Array.isArray(f.tags) ? f.tags : [];

		if (existing.hasNode(f.id)) {
			const attrs: Record<string, unknown> = {
				size: findingSize,
				color: agentColorFn(f.agent_id),
				label: findingLabel,
				confidence: clamped,
				category: f.category,
				fullTitle: f.title,
				refCount: refs.length,
				round: f.round,
				description: f.description,
				tags,
			};
			if (pinned) {
				attrs.x = pinned.x;
				attrs.y = pinned.y;
			}
			mergeNodeAttributesIfChanged(existing, f.id, attrs);
		} else {
			let x = 0;
			let y = 0;
			let placed = false;

			if (pinned) {
				x = pinned.x;
				y = pinned.y;
				placed = true;
			}

			const rand = mulberry32(hashString(f.id));

			if (!placed) {
				unpinnedAdded = true;
				for (const c of safeConnections) {
					const neighborId =
						c.from_finding_id === f.id ? c.to_finding_id : c.to_finding_id === f.id ? c.from_finding_id : null;
					if (neighborId && existing.hasNode(neighborId)) {
						const nx = existing.getNodeAttribute(neighborId, "x");
						const ny = existing.getNodeAttribute(neighborId, "y");
						const jitter = 300 + rand() * 300;
						const angle = rand() * Math.PI * 2;
						x = (Number.isFinite(nx) ? nx : 0) + Math.cos(angle) * jitter;
						y = (Number.isFinite(ny) ? ny : 0) + Math.sin(angle) * jitter;
						placed = true;
						break;
					}
				}
			}

			if (!placed) {
				let cx = 0;
				let cy = 0;
				let peerCount = 0;
				existing.forEachNode((_n, attrs) => {
					if (attrs.agentId === f.agent_id && Number.isFinite(attrs.x) && Number.isFinite(attrs.y)) {
						cx += attrs.x;
						cy += attrs.y;
						peerCount++;
					}
				});
				if (peerCount > 0) {
					cx /= peerCount;
					cy /= peerCount;
					const jitter = 400 + rand() * 400;
					const angle = rand() * Math.PI * 2;
					x = cx + Math.cos(angle) * jitter;
					y = cy + Math.sin(angle) * jitter;
					placed = true;
				}
			}

			if (!placed) {
				let cx = 0;
				let cy = 0;
				let count = 0;
				existing.forEachNode((_n, attrs) => {
					if (Number.isFinite(attrs.x) && Number.isFinite(attrs.y)) {
						cx += attrs.x;
						cy += attrs.y;
						count++;
					}
				});
				if (count > 0) {
					cx /= count;
					cy /= count;
				}
				const r = 800 + rand() * 600;
				const angle = rand() * Math.PI * 2;
				x = cx + Math.cos(angle) * r;
				y = cy + Math.sin(angle) * r;
			}

			existing.addNode(f.id, {
				x,
				y,
				size: findingSize,
				color: agentColorFn(f.agent_id),
				label: findingLabel,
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
			added.push(f.id);
		}
	}

	for (let i = 0; i < safeTheses.length; i++) {
		const thesis = safeTheses[i];
		const thesisNodeId = `thesis:${thesis.id}`;
		const pinned = getValidPinnedPosition(pinnedPositions, thesisNodeId);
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

		const thesisLabel = `T${thesisIndexMap?.get(thesis.id) ?? i + 1}`;

		if (existing.hasNode(thesisNodeId)) {
			const attrs: Record<string, unknown> = {
				size,
				color: isHighEmergence ? GRAPH_COLORS.thesisHighEmergence : GRAPH_COLORS.thesis,
				label: thesisLabel,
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
			if (pinned) {
				attrs.x = pinned.x;
				attrs.y = pinned.y;
			}
			mergeNodeAttributesIfChanged(existing, thesisNodeId, attrs);
		} else {
			let x = 0;
			let y = 0;
			if (pinned) {
				x = pinned.x;
				y = pinned.y;
			} else {
				unpinnedAdded = true;
				let count = 0;
				for (const e of evidence) {
					if (existing.hasNode(e.finding_id)) {
						const nx = existing.getNodeAttribute(e.finding_id, "x");
						const ny = existing.getNodeAttribute(e.finding_id, "y");
						if (Number.isFinite(nx) && Number.isFinite(ny)) {
							x += nx;
							y += ny;
							count++;
						}
					}
				}
				if (count > 0) {
					x /= count;
					y /= count;
				}
			}

			existing.addNode(thesisNodeId, {
				x,
				y,
				size,
				color: isHighEmergence ? GRAPH_COLORS.thesisHighEmergence : GRAPH_COLORS.thesis,
				label: thesisLabel,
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
			});
			added.push(thesisNodeId);
		}
	}

	const edgesToRemove: string[] = [];
	existing.forEachEdge((edge) => {
		if (!expectedEdges.has(edge)) edgesToRemove.push(edge);
	});
	for (const edge of edgesToRemove) existing.dropEdge(edge);

	for (const [edgeKey, c] of bestConnections) {
		if (!existing.hasNode(c.from_finding_id) || !existing.hasNode(c.to_finding_id)) continue;
		const attrs = buildConnectionEdgeAttrs(c, findingMap);
		if (existing.hasEdge(edgeKey)) {
			mergeEdgeAttributesIfChanged(existing, edgeKey, attrs);
		} else {
			existing.addEdgeWithKey(edgeKey, c.from_finding_id, c.to_finding_id, attrs);
		}
	}

	const seenEvKeys = new Set<string>();
	for (const thesis of safeTheses) {
		const thesisNodeId = `thesis:${thesis.id}`;
		if (!existing.hasNode(thesisNodeId)) continue;
		for (const e of Array.isArray(thesis.evidence) ? thesis.evidence : []) {
			if (!existing.hasNode(e.finding_id)) continue;
			const edgeKey = evidenceEdgeKey(e.finding_id, thesis.id);
			if (seenEvKeys.has(edgeKey)) continue;
			seenEvKeys.add(edgeKey);
			const sourceFinding = findingMap.get(e.finding_id);
			const attrs = buildEvidenceEdgeAttrs(e, sourceFinding, agentColorFn);
			if (existing.hasEdge(edgeKey)) {
				mergeEdgeAttributesIfChanged(existing, edgeKey, attrs);
			} else {
				existing.addEdgeWithKey(edgeKey, e.finding_id, thesisNodeId, attrs);
			}
		}
	}

	// Only push apart unpinned live arrivals; pinned replay nodes stay exact with zero jitter
	if (unpinnedAdded && added.length > 0 && existing.order > 1) {
		repelNodes(existing, { passes: MERGE_SPREAD_PASSES, pinnedPositions });
	}

	return { added, removed };
}
