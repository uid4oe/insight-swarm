// ── Display Constants ───────────────────────────────────────────────────────
// Status labels, relationship colors, and task status styling.

import type { Theme } from "./theme";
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

/** Hex values for canvas/Sigma rendering in dark mode (keep in sync with --color-rel-* CSS tokens). */
export const RELATIONSHIP_COLORS: Record<ConnectionRelationship, string> = {
	supports: "#4ade80",
	contradicts: "#f87171",
	enables: "#60a5fa",
	amplifies: "#fbbf24",
};

/** High-contrast hex values for canvas/Sigma rendering in light mode (keep in sync with light --color-rel-* tokens). */
export const RELATIONSHIP_COLORS_LIGHT: Record<ConnectionRelationship, string> = {
	supports: "#166534",
	contradicts: "#b91c1c",
	enables: "#1d4ed8",
	amplifies: "#92400e",
};

export function getRelationshipColors(theme: Theme = "dark"): Record<ConnectionRelationship, string> {
	return theme === "light" ? RELATIONSHIP_COLORS_LIGHT : RELATIONSHIP_COLORS;
}

export function getRelationshipColor(relationship: ConnectionRelationship, theme: Theme = "dark"): string {
	return getRelationshipColors(theme)[relationship];
}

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
