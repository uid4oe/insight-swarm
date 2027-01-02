// ── Agent Resolution ────────────────────────────────────────────────────────
// Dynamic agent color, label, and description lookups from AgentMeta,
// falling back to canonical shared AGENT_DEFINITION_MAP before hash fallbacks.

import { AGENT_DEFINITION_MAP } from "../../../shared/agent-definitions.js";
import type { Theme } from "./theme";
import type { AgentMeta } from "./types";

const DEFAULT_COLORS = ["#b07cf0", "#38bdf8", "#f0c040", "#4ade80", "#f472b6", "#fb923c", "#a78bfa", "#34d399"];

const LIGHT_INK_COLOR_MAP: Record<string, string> = {
	"#c084fc": "#7c3aed",
	"#22d3ee": "#0e7490",
	"#fb923c": "#9a3412",
	"#4ade80": "#166534",
	"#f472b6": "#be185d",
	"#b07cf0": "#7c3aed",
	"#38bdf8": "#0369a1",
	"#f0c040": "#854d0e",
	"#a78bfa": "#6d28d9",
	"#34d399": "#047857",
};

function relativeLuminance(r: number, g: number, b: number): number {
	const toLinear = (c: number) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(lumA: number, lumB: number): number {
	const lighter = Math.max(lumA, lumB);
	const darker = Math.min(lumA, lumB);
	return (lighter + 0.05) / (darker + 0.05);
}

const LIGHT_SURFACE_LUMINANCE = relativeLuminance(0xf1, 0xef, 0xe9);
const MIN_LIGHT_INK_CONTRAST = 4.5;

function darkenHexForLightSurface(hex: string): string {
	const normalized = hex.toLowerCase();
	const mapped = LIGHT_INK_COLOR_MAP[normalized];
	if (mapped) return mapped;
	if (!/^#[0-9a-f]{6}$/i.test(normalized)) return hex;

	const r = Number.parseInt(normalized.slice(1, 3), 16);
	const g = Number.parseInt(normalized.slice(3, 5), 16);
	const b = Number.parseInt(normalized.slice(5, 7), 16);
	if (contrastRatio(LIGHT_SURFACE_LUMINANCE, relativeLuminance(r, g, b)) >= MIN_LIGHT_INK_CONTRAST) {
		return hex;
	}

	let low = 0;
	let high = 1;
	let bestR = 0;
	let bestG = 0;
	let bestB = 0;
	for (let i = 0; i < 16; i++) {
		const mid = (low + high) / 2;
		const cr = Math.floor(r * mid);
		const cg = Math.floor(g * mid);
		const cb = Math.floor(b * mid);
		if (contrastRatio(LIGHT_SURFACE_LUMINANCE, relativeLuminance(cr, cg, cb)) >= MIN_LIGHT_INK_CONTRAST) {
			bestR = cr;
			bestG = cg;
			bestB = cb;
			low = mid;
		} else {
			high = mid;
		}
	}
	return `#${bestR.toString(16).padStart(2, "0")}${bestG.toString(16).padStart(2, "0")}${bestB.toString(16).padStart(2, "0")}`;
}

export function adaptAgentColorForTheme(color: string, theme: Theme = "dark"): string {
	return theme === "light" ? darkenHexForLightSurface(color) : color;
}

/** Deterministic hash-based fallback color for unknown agent IDs. */
function hashColor(agentId: string): string {
	let hash = 0;
	for (const ch of agentId) hash = ((hash << 5) - hash + ch.charCodeAt(0)) | 0;
	return DEFAULT_COLORS[Math.abs(hash) % DEFAULT_COLORS.length];
}

/** Pre-built Map keyed by lowercase agent ID for O(1) lookups. */
export type AgentMap = Map<string, AgentMeta>;

export function buildAgentMap(meta?: AgentMeta[]): AgentMap {
	const map = new Map<string, AgentMeta>();
	if (meta) {
		for (const m of meta) map.set(m.id.toLowerCase(), m);
	}
	return map;
}

function lookupAgentMeta(key: string, meta?: AgentMeta[] | AgentMap): AgentMeta | undefined {
	return meta instanceof Map ? meta.get(key) : meta?.find((m) => m.id.toLowerCase() === key);
}

function resolveAgent(agentId: string, meta?: AgentMeta[] | AgentMap): AgentMeta | undefined {
	const key = agentId.toLowerCase();
	const fromMeta = lookupAgentMeta(key, meta);
	if (fromMeta) return fromMeta;
	const builtin = AGENT_DEFINITION_MAP.get(key);
	if (!builtin) return undefined;
	return {
		id: builtin.id,
		label: builtin.shortLabel,
		color: builtin.color,
		description: builtin.description,
		perspective: builtin.perspective,
	};
}

export function getAgentColor(agentId: string, meta?: AgentMeta[] | AgentMap, theme: Theme = "dark"): string {
	const base = resolveAgent(agentId, meta)?.color ?? hashColor(agentId.toLowerCase());
	return adaptAgentColorForTheme(base, theme);
}

function prettifyAgentId(agentId: string): string {
	return agentId
		.replace(/^agent_/, "")
		.replace(/_dd$/, "")
		.replace(/_/g, " ")
		.replace(/\b\w/g, (c) => c.toUpperCase());
}

const MAX_SHORT_LABEL_LEN = 14;

function toTitleCase(input: string, preserveShortAcronyms: boolean): string {
	return input
		.split(/\s+/)
		.filter(Boolean)
		.map((word) => {
			if (word === "&" || word === "/") return word;
			if (preserveShortAcronyms && word === word.toUpperCase() && word.length <= 4 && /^[A-Z0-9&/]+$/.test(word)) {
				return word;
			}
			return word
				.split(/([&/])/)
				.map((part) => {
					if (!part || part === "&" || part === "/") return part;
					if (part.length === 1 && word.includes("&")) return part.toUpperCase();
					return part[0].toUpperCase() + part.slice(1).toLowerCase();
				})
				.join("");
		})
		.join(" ");
}

export function getAgentLabel(agentId: string, meta?: AgentMeta[] | AgentMap): string {
	return resolveAgent(agentId, meta)?.label ?? prettifyAgentId(agentId);
}

export function getAgentShortLabel(agentId: string, meta?: AgentMeta[] | AgentMap): string {
	const key = agentId.toLowerCase();
	const builtin = AGENT_DEFINITION_MAP.get(key);
	if (builtin) return builtin.shortLabel;

	const fromMeta = lookupAgentMeta(key, meta);
	const raw = (fromMeta?.label?.trim() || prettifyAgentId(agentId)).replace(/\s+/g, " ");
	const isAllUpper = raw === raw.toUpperCase() && raw !== raw.toLowerCase();
	let concise = raw;

	if (concise.length > MAX_SHORT_LABEL_LEN && /[&/]/.test(concise)) {
		const firstPart = concise.split(/[&/]/)[0]?.trim();
		if (firstPart) concise = firstPart;
	}

	const titled = toTitleCase(concise, !isAllUpper);
	if (titled.length <= MAX_SHORT_LABEL_LEN) return titled;
	return `${titled.slice(0, MAX_SHORT_LABEL_LEN - 1).trimEnd()}…`;
}

export function getAgentDescription(agentId: string, meta?: AgentMeta[] | AgentMap): string {
	return resolveAgent(agentId, meta)?.description ?? `Research agent: ${agentId}`;
}
