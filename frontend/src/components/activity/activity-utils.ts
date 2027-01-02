import { UUID_PATTERN } from "../../lib/emergence-analytics";
import { formatClockMs, truncateExcerpt } from "../../lib/format";
import type { ActivityEntry } from "../../lib/types";

export type ActionCategory = "knowledge" | "synthesis" | "collaboration" | "research" | "lifecycle";

export interface ActionMeta {
	icon: string;
	verb: string;
	category: ActionCategory;
	accent: string;
}

const ACTION_META: Record<string, ActionMeta> = {
	write_finding: { icon: "◆", verb: "Finding", category: "knowledge", accent: "text-action-finding" },
	create_connection: { icon: "━", verb: "Link", category: "knowledge", accent: "text-action-connection" },
	react_to_finding: { icon: "↩", verb: "Reaction", category: "knowledge", accent: "text-action-reaction" },
	skip_reaction: { icon: "·", verb: "Skip", category: "knowledge", accent: "text-text-quaternary" },
	create_thesis: { icon: "★", verb: "Thesis", category: "synthesis", accent: "text-action-thesis" },
	vote_on_thesis: { icon: "▲", verb: "Vote", category: "synthesis", accent: "text-action-vote" },
	thesis_challenge: { icon: "⚡", verb: "Challenge", category: "synthesis", accent: "text-error" },
	mark_round_ready: { icon: "✓", verb: "Ready", category: "collaboration", accent: "text-action-ready" },
	post_question: { icon: "?", verb: "Question", category: "collaboration", accent: "text-action-question" },
	query_findings_by_tags: { icon: "⊞", verb: "Query", category: "research", accent: "text-text-quaternary" },
	traverse_connections: { icon: "⊞", verb: "Traverse", category: "research", accent: "text-text-quaternary" },
	web_search: { icon: "⌕", verb: "Search", category: "research", accent: "text-text-quaternary" },
	web_read: { icon: "⊞", verb: "Read", category: "research", accent: "text-text-quaternary" },
	started: { icon: "▸", verb: "Online", category: "lifecycle", accent: "text-success/90" },
	killed: { icon: "✗", verb: "Offline", category: "lifecycle", accent: "text-error/90" },
	agent_died: { icon: "✗", verb: "Died", category: "lifecycle", accent: "text-error/90" },
};

const LEADING_UUID_PREFIX_RE = new RegExp(
	`^(?:(?:finding|thesis|connection)\\s+)?[\\\`\\[]?${UUID_PATTERN}[\\\`\\]]?\\s*[:—–|-]?\\s*`,
	"i",
);
const PAREN_UUID_RE = new RegExp(`\\s*\\([^)]*${UUID_PATTERN}[^)]*\\)`, "gi");
const WRAPPED_UUID_RE = new RegExp(`\\s*[\\\`\\[]${UUID_PATTERN}[\\\`\\]]`, "gi");
const BARE_UUID_RE = new RegExp(`\\b${UUID_PATTERN}\\b`, "gi");

export function getActionMeta(action: string): ActionMeta {
	return (
		ACTION_META[action] ?? {
			icon: "·",
			verb: action.replace(/_/g, " "),
			category: "lifecycle" as ActionCategory,
			accent: "text-text-quaternary",
		}
	);
}

export interface CleanSummaryOptions {
	truncate?: boolean;
}

export function cleanSummary(summary: string, options?: CleanSummaryOptions): string {
	let s = summary
		.replace(/^[A-Z][A-Z0-9 _-]*:\s*/, "")
		.replace(LEADING_UUID_PREFIX_RE, "")
		.replace(PAREN_UUID_RE, "")
		.replace(WRAPPED_UUID_RE, "")
		.replace(BARE_UUID_RE, "")
		.replace(/^Reacted to finding\s*(and\s*)?/i, "")
		.replace(/^Created follow-up:\s*/i, "")
		.replace(/^(Wrote|Created|Added)\s+(a\s+)?(new\s+)?finding:\s*/i, "")
		.replace(/^(Created|Added)\s+(a\s+)?(new\s+)?connection:\s*/i, "")
		.replace(/^(Created|Proposed)\s+(a\s+)?(new\s+)?thesis:\s*/i, "")
		.replace(/^Connected findings:\s*/i, "")
		.replace(
			/—\s*(supports|contradicts|enables|amplifies)\s*(?:→|->|to\b)/gi,
			(_match, rel: string) => ` — ${rel.toLowerCase()} → `,
		)
		.replace(/\s*→\s*/g, " → ")
		.replace(/\s*\[[a-z_-]+\]/gi, "")
		.replace(/\s*\(strength:?\s*[\d.]+\)/gi, "")
		.replace(/\s*\(confidence:?\s*[\d.]+\)/gi, "")
		.replace(/^Voted\s+"?support"?\s+on:?\s+(?:thesis\s+)?/i, "Supported: ")
		.replace(/^Voted\s+"?challenge"?\s+on:?\s+(?:thesis\s+)?/i, "Challenged: ")
		.replace(/^Marked round ready\b.*/i, "")
		.replace(/\s+/g, " ")
		.replace(/^[\s,;:·—–-]+/, "")
		.trim();

	if (s.startsWith("⚡") && /—\s*(supports|enables|amplifies)\s*→/i.test(s)) {
		s = s.replace(/^⚡\s*/, "");
	}

	s = s.replace(/^(Supported|Challenged):\s*["“](.+)["”]$/, "$1: $2");

	if (s.length > 0 && s[0] >= "a" && s[0] <= "z") {
		s = s[0].toUpperCase() + s.slice(1);
	}

	return options?.truncate === false ? s : truncateExcerpt(s, 120);
}

export function formatReplayOffset(eventTimestamp: string, startedAt: string): string {
	const eventTs = Date.parse(eventTimestamp);
	const startTs = Date.parse(startedAt);
	if (Number.isNaN(eventTs) || Number.isNaN(startTs)) return "";
	const diffMs = Math.max(0, eventTs - startTs);
	return `+${formatClockMs(diffMs)}`;
}

export interface RoundStats {
	findings: number;
	connections: number;
	reactions: number;
	theses: number;
}

export function computeRoundStats(entries: ActivityEntry[]): RoundStats {
	const stats: RoundStats = { findings: 0, connections: 0, reactions: 0, theses: 0 };
	for (const e of entries) {
		switch (e.action) {
			case "write_finding":
				stats.findings++;
				break;
			case "create_connection":
				stats.connections++;
				break;
			case "react_to_finding":
				stats.reactions++;
				break;
			case "create_thesis":
				stats.theses++;
				break;
		}
	}
	return stats;
}

function compareActivityIdsNewestFirst(idA: number, idB: number): number {
	// DB IDs increase with time; synthetic replay IDs decrease (-(seq + 1)), so more negative is newer.
	if (idA > 0 && idB > 0) return idB - idA;
	if (idA < 0 && idB < 0) return idA - idB;
	return 0;
}

export function sortActivityEntriesNewestFirst(entries: ReadonlyArray<ActivityEntry>): ActivityEntry[] {
	if (entries.length <= 1) return entries.slice();
	const keyed = entries.map((entry) => ({
		entry,
		time: Date.parse(entry.created_at) || 0,
	}));
	keyed.sort((a, b) => {
		if (b.time !== a.time) return b.time - a.time;
		return compareActivityIdsNewestFirst(a.entry.id ?? 0, b.entry.id ?? 0);
	});
	return keyed.map((item) => item.entry);
}

export const NOISE_ACTIONS = new Set([
	"conversation_history",
	"query_findings_by_tags",
	"traverse_connections",
	"skip_reaction",
	"round_progress",
	"find_tensions",
]);
