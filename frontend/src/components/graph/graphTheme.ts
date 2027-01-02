import type { ProgramInfo } from "sigma/rendering";
import { type AgentMap, getAgentColor } from "../../lib/agents";
import { GRAPH_COLORS, RELATIONSHIP_COLORS, RELATIONSHIP_COLORS_LIGHT } from "../../lib/constants";
import { getActiveTheme, parseTheme, type Theme } from "../../lib/theme";
import type { AgentMeta, ConnectionRelationship } from "../../lib/types";

export interface GraphThemePalette {
	theme: Theme;
	stageBg: string;
	stageBgRgb: readonly [number, number, number];
	dimmedNode: string;
	softClusterNodeAlpha: number;
	softClusterEdge: string;
	defaultNode: string;
	defaultEdge: string;
	thesisNode: string;
	thesisHighEmergenceNode: string;
	relationships: Record<ConnectionRelationship, string>;
	contradictsRestingEdge: string;
	edgeAlpha: {
		contradictsCross: number;
		contradictsSame: number;
		crossAgent: number;
		sameAgent: number;
		evidencePrimary: number;
		evidenceSupporting: number;
		evidenceContextual: number;
	};
	nodeLabel: {
		fill: string;
		dimmedFill: string;
		halo: string;
		dimmedHalo: string;
	};
	badge: {
		fill: string;
		border: string;
		text: string;
		stem: string;
	};
}

/** Light-mode graph node fills — each achieves >= 3.0:1 fill contrast against #f6f5f1. */
const LIGHT_NODE_COLOR_MAP: Record<string, string> = {
	"#c084fc": "#8b5cf6",
	"#22d3ee": "#0891b2",
	"#fb923c": "#ea580c",
	"#4ade80": "#159947",
	"#f472b6": "#db2777",
	"#b07cf0": "#8b5cf6",
	"#38bdf8": "#0284c7",
	"#f0c040": "#a16207",
	"#a78bfa": "#7c3aed",
	"#34d399": "#059669",
};

const DARK_GRAPH_PALETTE: GraphThemePalette = {
	theme: "dark",
	stageBg: "#0b0b0f",
	stageBgRgb: [11 / 255, 11 / 255, 15 / 255],
	dimmedNode: "#16161e",
	softClusterNodeAlpha: 0.32,
	softClusterEdge: "rgba(120, 124, 148, 0.18)",
	defaultNode: GRAPH_COLORS.defaultNode,
	defaultEdge: GRAPH_COLORS.defaultEdge,
	thesisNode: GRAPH_COLORS.thesis,
	thesisHighEmergenceNode: GRAPH_COLORS.thesisHighEmergence,
	relationships: RELATIONSHIP_COLORS,
	contradictsRestingEdge: "rgba(248,113,113,0.85)",
	edgeAlpha: {
		contradictsCross: 0.85,
		contradictsSame: 0.72,
		crossAgent: 0.62,
		sameAgent: 0.44,
		evidencePrimary: 0.64,
		evidenceSupporting: 0.48,
		evidenceContextual: 0.36,
	},
	nodeLabel: {
		fill: "#ffffff",
		dimmedFill: "rgba(255, 255, 255, 0.75)",
		halo: "rgba(8, 9, 14, 0.92)",
		dimmedHalo: "rgba(8, 9, 14, 0.78)",
	},
	badge: {
		fill: "rgba(12, 12, 18, 0.94)",
		border: "rgba(255, 255, 255, 0.16)",
		text: "rgba(244, 244, 248, 0.96)",
		stem: "rgba(255, 255, 255, 0.24)",
	},
};

const LIGHT_GRAPH_PALETTE: GraphThemePalette = {
	theme: "light",
	stageBg: "#f6f5f1",
	stageBgRgb: [246 / 255, 245 / 255, 241 / 255],
	dimmedNode: "#dedbd2",
	softClusterNodeAlpha: 0.36,
	softClusterEdge: "rgba(82, 80, 76, 0.22)",
	defaultNode: "#8c887e",
	defaultEdge: "#c8c4b9",
	thesisNode: "#c26a08",
	thesisHighEmergenceNode: "#b45309",
	relationships: RELATIONSHIP_COLORS_LIGHT,
	contradictsRestingEdge: "rgba(185,28,28,0.88)",
	edgeAlpha: {
		contradictsCross: 0.9,
		contradictsSame: 0.78,
		crossAgent: 0.72,
		sameAgent: 0.52,
		evidencePrimary: 0.72,
		evidenceSupporting: 0.56,
		evidenceContextual: 0.42,
	},
	nodeLabel: {
		fill: "#141413",
		dimmedFill: "rgba(20, 20, 19, 0.72)",
		halo: "rgba(246, 245, 241, 0.94)",
		dimmedHalo: "rgba(246, 245, 241, 0.84)",
	},
	badge: {
		fill: "rgba(255, 255, 255, 0.96)",
		border: "rgba(20, 20, 19, 0.14)",
		text: "#141413",
		stem: "rgba(20, 20, 19, 0.28)",
	},
};

interface ThemeUniformLocations {
	bgColor: WebGLUniformLocation | null;
	isLight: WebGLUniformLocation | null;
}

const themeUniformCache = new WeakMap<WebGLProgram, ThemeUniformLocations>();

export function applyGraphThemeUniforms(programInfo: ProgramInfo): void {
	if (programInfo.isPicking) return;
	const { gl, program } = programInfo;
	let locs = themeUniformCache.get(program);
	if (!locs) {
		locs = {
			bgColor: gl.getUniformLocation(program, "u_bgColor"),
			isLight: gl.getUniformLocation(program, "u_isLight"),
		};
		themeUniformCache.set(program, locs);
	}
	const palette = getGraphThemePalette(getActiveTheme());
	if (locs.bgColor) {
		gl.uniform3f(locs.bgColor, palette.stageBgRgb[0], palette.stageBgRgb[1], palette.stageBgRgb[2]);
	}
	if (locs.isLight) {
		gl.uniform1f(locs.isLight, palette.theme === "light" ? 1 : 0);
	}
}

export function resolveGraphTheme(theme?: Theme): Theme {
	if (theme) return theme;
	if (typeof document !== "undefined") {
		const fromDom = parseTheme(document.documentElement?.getAttribute("data-theme"));
		if (fromDom) return fromDom;
	}
	return "dark";
}

export function getGraphThemePalette(theme?: Theme): GraphThemePalette {
	return resolveGraphTheme(theme) === "light" ? LIGHT_GRAPH_PALETTE : DARK_GRAPH_PALETTE;
}

export function getGraphAgentColor(agentId: string, meta?: AgentMeta[] | AgentMap, theme: Theme = "dark"): string {
	const darkColor = getAgentColor(agentId, meta, "dark");
	if (theme !== "light") return darkColor;
	return LIGHT_NODE_COLOR_MAP[darkColor.toLowerCase()] ?? getAgentColor(agentId, meta, "light");
}
