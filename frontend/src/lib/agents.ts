// ── Agent Resolution ────────────────────────────────────────────────────────
// Dynamic agent color, label, and description lookups from AgentMeta,
// falling back to canonical shared AGENT_DEFINITION_MAP before hash fallbacks.

import { AGENT_DEFINITION_MAP } from "../../../shared/agent-definitions.js";
import type { AgentMeta } from "./types";

const DEFAULT_COLORS = ["#b07cf0", "#38bdf8", "#f0c040", "#4ade80", "#f472b6", "#fb923c", "#a78bfa", "#34d399"];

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

export function getAgentColor(agentId: string, meta?: AgentMeta[] | AgentMap): string {
	return resolveAgent(agentId, meta)?.color ?? hashColor(agentId.toLowerCase());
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
