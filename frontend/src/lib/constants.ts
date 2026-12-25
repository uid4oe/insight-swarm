// ── Display Constants ───────────────────────────────────────────────────────
// Status labels, relationship colors, and task status styling.

import type { AgentStatusType, ConnectionRelationship } from "./types";

export const STATUS_LABELS: Record<AgentStatusType, string> = {
	idle: "Idle",
	thinking: "Thinking",
	tool_use: "Using tools",
	writing: "Writing finding",
	reacting: "Reacting",
	waiting: "Waiting",
	dead: "Offline",
	round_ready: "Round complete",
};

/** Hex values for canvas/Sigma rendering (keep in sync with --color-rel-* CSS tokens). */
export const RELATIONSHIP_COLORS: Record<ConnectionRelationship, string> = {
	supports: "#4ade80",
	contradicts: "#f87171",
	enables: "#60a5fa",
	amplifies: "#fbbf24",
};

export const RELATIONSHIP_ICONS: Record<ConnectionRelationship, string> = {
	supports: "+",
	contradicts: "!",
	enables: "\u2192",
	amplifies: "++",
};

export const RELATIONSHIP_TEXT_COLORS: Record<ConnectionRelationship, string> = {
	supports: "text-rel-supports",
	contradicts: "text-rel-contradicts",
	enables: "text-rel-enables",
	amplifies: "text-rel-amplifies",
};

/** Graph canvas colors — keep in sync with CSS tokens. */
export const GRAPH_COLORS = {
	thesis: "#fbbf24",
	thesisHighEmergence: "#f59e0b",
	defaultNode: "#555",
	defaultEdge: "#2a2a3a",
} as const;
