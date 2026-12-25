import type Graph from "graphology";
import { RELATIONSHIP_COLORS } from "../../lib/constants";
import { withAlpha } from "./graphBuilder";

let _dimmedColor: string | null = null;
function getDimmedColor(): string {
	if (!_dimmedColor) {
		if (typeof document !== "undefined" && typeof getComputedStyle !== "undefined") {
			_dimmedColor =
				getComputedStyle(document.documentElement).getPropertyValue("--color-graph-dimmed").trim() || "#16161e";
		} else {
			_dimmedColor = "#16161e";
		}
	}
	return _dimmedColor;
}

function softClusterColor(color: unknown, fallback: string): string {
	if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) {
		return withAlpha(color, 0.32);
	}
	return fallback;
}

const SOFT_CLUSTER_EDGE_COLOR = "rgba(120, 124, 148, 0.18)";
const CONTRADICTS_RESTING_COLOR = withAlpha(RELATIONSHIP_COLORS.contradicts, 0.85);

export function createNodeReducer(
	effectiveHover: string | null,
	neighbors: Map<string, Set<string>>,
	thesisEvidenceSets: Map<string, Set<string>>,
	persistent = false,
	searchMatchIds: Set<string> | null = null,
	innerHoverNode: string | null = null,
) {
	if (!effectiveHover && !searchMatchIds) {
		// biome-ignore lint/suspicious/noExplicitAny: sigma node attrs are untyped
		return (_node: string, data: any) => data;
	}

	const dimmed = getDimmedColor();
	const isThesisFocus = effectiveHover?.startsWith("thesis:") ?? false;
	const evidenceSet = effectiveHover && isThesisFocus ? thesisEvidenceSets.get(effectiveHover) : null;
	const neighborSet = effectiveHover ? neighbors.get(effectiveHover) : null;
	const activeInnerHover =
		persistent &&
		effectiveHover &&
		isThesisFocus &&
		evidenceSet &&
		innerHoverNode &&
		innerHoverNode !== effectiveHover &&
		evidenceSet.has(innerHoverNode)
			? innerHoverNode
			: null;
	const innerNeighbors = activeInnerHover ? neighbors.get(activeInnerHover) : null;

	// biome-ignore lint/suspicious/noExplicitAny: sigma node attrs are untyped
	return (node: string, data: any) => {
		if (effectiveHover) {
			if (isThesisFocus && evidenceSet) {
				if (activeInnerHover) {
					if (node === activeInnerHover) {
						return { ...data, zIndex: 3, forceLabel: true, showTitleBadge: true, size: data.size * 1.35 };
					}
					if (node === effectiveHover) {
						return { ...data, zIndex: 2, forceLabel: true, showTitleBadge: true };
					}
					if (evidenceSet.has(node) && (innerNeighbors?.has(node) || searchMatchIds?.has(node))) {
						return { ...data, zIndex: 2, forceLabel: true, showTitleBadge: true, size: data.size * 1.15 };
					}
					if (evidenceSet.has(node)) {
						return {
							...data,
							color: softClusterColor(data.color, dimmed),
							zIndex: 1,
							forceLabel: true,
							showTitleBadge: false,
							labelDimmed: true,
							size: data.size * 0.9,
						};
					}
					return { ...data, hidden: true };
				}

				if (persistent && searchMatchIds !== null) {
					if (node !== effectiveHover && !evidenceSet.has(node)) {
						return { ...data, hidden: true };
					}
					if (searchMatchIds.has(node)) {
						if (node === effectiveHover) {
							return { ...data, zIndex: 3, forceLabel: true, showTitleBadge: true };
						}
						return { ...data, zIndex: 2, forceLabel: true, showTitleBadge: true, size: data.size * 1.25 };
					}
					if (node === effectiveHover) {
						return {
							...data,
							color: softClusterColor(data.color, dimmed),
							zIndex: 1,
							forceLabel: true,
							showTitleBadge: false,
							labelDimmed: true,
						};
					}
					return {
						...data,
						color: softClusterColor(data.color, dimmed),
						zIndex: 1,
						forceLabel: true,
						showTitleBadge: false,
						labelDimmed: true,
						size: data.size * 0.9,
					};
				}

				if (node === effectiveHover) {
					return { ...data, zIndex: 2, forceLabel: true, showTitleBadge: persistent };
				}
				if (evidenceSet.has(node)) {
					return {
						...data,
						zIndex: 1,
						forceLabel: true,
						showTitleBadge: persistent || Boolean(searchMatchIds?.has(node)),
					};
				}
				if (persistent) {
					return { ...data, hidden: true };
				}
				if (searchMatchIds?.has(node)) {
					return { ...data, zIndex: 1, forceLabel: true, showTitleBadge: true, size: data.size * 1.15 };
				}
				return { ...data, color: dimmed, label: null, zIndex: 0, showTitleBadge: false, size: data.size * 0.8 };
			}

			if (node === effectiveHover) {
				return { ...data, zIndex: 2, forceLabel: true, showTitleBadge: false, size: data.size * 1.4 };
			}
			if (neighborSet?.has(node)) {
				return {
					...data,
					zIndex: 1,
					forceLabel: true,
					showTitleBadge: Boolean(searchMatchIds?.has(node)),
					size: data.size * 1.2,
				};
			}
			if (searchMatchIds?.has(node)) {
				return { ...data, zIndex: 1, forceLabel: true, showTitleBadge: true, size: data.size * 1.15 };
			}
			return { ...data, color: dimmed, label: null, zIndex: 0, showTitleBadge: false, size: data.size * 0.8 };
		}

		if (searchMatchIds) {
			if (searchMatchIds.has(node)) {
				return { ...data, zIndex: 2, forceLabel: true, showTitleBadge: true, size: data.size * 1.25 };
			}
			return { ...data, color: dimmed, label: null, zIndex: 0, showTitleBadge: false, size: data.size * 0.75 };
		}

		return data;
	};
}

export function createEdgeReducer(
	effectiveHover: string | null,
	graph: Graph,
	thesisEvidenceSets: Map<string, Set<string>>,
	searchMatchIds: Set<string> | null = null,
	innerHoverNode: string | null = null,
) {
	if (!effectiveHover && !searchMatchIds) {
		// biome-ignore lint/suspicious/noExplicitAny: sigma edge attrs are untyped
		return (_edge: string, data: any) => {
			if (data.isContradicts) {
				const size = Math.max(data.size ?? 1.85, 2.2);
				if (data.color === CONTRADICTS_RESTING_COLOR && data.size === size && data.zIndex === 2) {
					return data;
				}
				return {
					...data,
					color: CONTRADICTS_RESTING_COLOR,
					size,
					zIndex: 2,
				};
			}
			if (data.isCrossAgent) {
				const size = Math.max(data.size ?? 1.3, 1.5);
				if (data.size === size && data.zIndex === 1) {
					return data;
				}
				return {
					...data,
					size,
					zIndex: 1,
				};
			}
			if (data.zIndex === 0) {
				return data;
			}
			return { ...data, zIndex: 0 };
		};
	}

	const isThesisFocus = effectiveHover?.startsWith("thesis:") ?? false;
	const evidenceSet = effectiveHover && isThesisFocus ? thesisEvidenceSets.get(effectiveHover) : null;
	const activeInnerHover =
		effectiveHover &&
		isThesisFocus &&
		evidenceSet &&
		innerHoverNode &&
		innerHoverNode !== effectiveHover &&
		evidenceSet.has(innerHoverNode)
			? innerHoverNode
			: null;

	// biome-ignore lint/suspicious/noExplicitAny: sigma edge attrs are untyped
	return (edge: string, data: any) => {
		try {
			const source = graph.source(edge);
			const target = graph.target(edge);

			if (effectiveHover) {
				if (isThesisFocus && evidenceSet) {
					const sourceIn = evidenceSet.has(source) || source === effectiveHover;
					const targetIn = evidenceSet.has(target) || target === effectiveHover;
					if (!sourceIn || !targetIn) {
						return { ...data, hidden: true };
					}

					if (activeInnerHover) {
						const touchesInner = source === activeInnerHover || target === activeInnerHover;
						if (touchesInner) {
							if (data.isContradicts) {
								return {
									...data,
									color: RELATIONSHIP_COLORS.contradicts,
									size: Math.max((data.size ?? 1.5) * 2.6, 3.2),
									zIndex: 3,
								};
							}
							return {
								...data,
								size:
									data.isCrossAgent || data.isEvidenceEdge
										? Math.max((data.size ?? 1) * 2.2, 2.2)
										: Math.max((data.size ?? 0.8) * 1.6, 1.4),
								zIndex: data.isCrossAgent || data.isEvidenceEdge ? 2 : 1,
							};
						}
						return {
							...data,
							color: SOFT_CLUSTER_EDGE_COLOR,
							size: Math.max((data.size ?? 1) * 0.65, 0.6),
							zIndex: 0,
						};
					}

					if (searchMatchIds !== null) {
						const touchesMatch = searchMatchIds.has(source) || searchMatchIds.has(target);
						if (!touchesMatch) {
							return {
								...data,
								color: SOFT_CLUSTER_EDGE_COLOR,
								size: Math.max((data.size ?? 1) * 0.65, 0.6),
								zIndex: 0,
							};
						}
					}

					if (data.isContradicts) {
						return {
							...data,
							color: RELATIONSHIP_COLORS.contradicts,
							size: Math.max((data.size ?? 1.5) * 2.4, 3.0),
							zIndex: 3,
						};
					}
					return {
						...data,
						size: data.isCrossAgent ? Math.max((data.size ?? 1) * 2.2, 2.0) : Math.max((data.size ?? 0.8) * 1.6, 1.4),
						zIndex: data.isCrossAgent ? 2 : 1,
					};
				}

				if (source === effectiveHover || target === effectiveHover) {
					if (data.isContradicts) {
						return {
							...data,
							color: RELATIONSHIP_COLORS.contradicts,
							size: Math.max((data.size ?? 1.5) * 2.2, 3.0),
							zIndex: 3,
						};
					}
					return {
						...data,
						size: data.isCrossAgent ? Math.max((data.size ?? 1) * 1.9, 1.8) : Math.max((data.size ?? 0.8) * 1.4, 1.1),
						zIndex: data.isCrossAgent ? 2 : 1,
					};
				}
				return { ...data, hidden: true };
			}

			if (searchMatchIds) {
				if (searchMatchIds.has(source) || searchMatchIds.has(target)) {
					if (data.isContradicts) {
						return {
							...data,
							color: RELATIONSHIP_COLORS.contradicts,
							size: Math.max((data.size ?? 1.5) * 1.8, 2.4),
							zIndex: 2,
						};
					}
					return {
						...data,
						size: data.isCrossAgent ? Math.max((data.size ?? 1) * 1.3, 1.3) : data.size,
						zIndex: 1,
					};
				}
				return { ...data, hidden: true };
			}

			return data;
		} catch {
			return { ...data, hidden: true };
		}
	};
}
