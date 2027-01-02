import { CONNECTION_RELATIONSHIPS, type ConnectionRelationship } from "./types";

const TASK_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/i;
const ENTITY_ID_RE = /^[a-z0-9_-]{1,80}$/i;
const FOCUS_ID_RE = /^(?:thesis:)?[a-z0-9_-]{1,80}$/i;
const AGENT_SLUG_RE = /^[a-z0-9_-]{1,64}$/i;
const NON_NEG_INT_RE = /^\d+$/;
const POS_INT_RE = /^[1-9]\d*$/;
const VALID_RELATIONSHIPS = new Set<string>(CONNECTION_RELATIONSHIPS);
const MAX_SEARCH_QUERY_LEN = 120;
const MAX_ROUTE_ROUND = 99;

export type RouteTab = "summary" | "graph";
export const VALID_REPLAY_SPEEDS = [1, 2, 4, 8] as const;
export type RouteReplaySpeed = (typeof VALID_REPLAY_SPEEDS)[number];
export const DEFAULT_REPLAY_SPEED: RouteReplaySpeed = 8;
const VALID_SPEEDS = new Set<number>(VALID_REPLAY_SPEEDS);
export type RouteRoundMode = "exact" | "cumulative";

export interface RouteState {
	taskId: string | null;
	isInvalidTaskPath?: boolean;
	mode?: "replay";
	step?: number;
	round?: number;
	speed?: RouteReplaySpeed;
	thesis?: string;
	finding?: string;
	focus?: string;
	agent?: string;
	tab?: RouteTab;
	rel?: ConnectionRelationship[];
	linked?: boolean;
	r?: number;
	rm?: RouteRoundMode;
	hide?: string[];
	q?: string;
}

export function isValidTaskId(candidate: string): boolean {
	return TASK_ID_RE.test(candidate);
}

function stripHash(value: string): string {
	const hashIdx = value.indexOf("#");
	return hashIdx >= 0 ? value.slice(0, hashIdx) : value;
}

export function parseTaskIdFromURL(pathname?: string): string | null {
	const rawPath = pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
	const path = stripHash(rawPath).split("?")[0] ?? "/";
	const match = path.match(/^\/tasks\/([^/]+)$/);
	if (!match) return null;
	const candidate = match[1];
	return isValidTaskId(candidate) ? candidate : null;
}

function parseNonNegInt(raw: string | null): number | undefined {
	if (!raw || !NON_NEG_INT_RE.test(raw)) return undefined;
	const n = Number.parseInt(raw, 10);
	return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function parsePosInt(raw: string | null): number | undefined {
	if (!raw || !POS_INT_RE.test(raw)) return undefined;
	const n = Number.parseInt(raw, 10);
	return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

function parseRoundInt(raw: string | null): number | undefined {
	const n = parsePosInt(raw);
	return n !== undefined && n <= MAX_ROUTE_ROUND ? n : undefined;
}

function parseEntityId(raw: string | null): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	return ENTITY_ID_RE.test(trimmed) ? trimmed : undefined;
}

function parseFocusId(raw: string | null): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	if (!FOCUS_ID_RE.test(trimmed)) return undefined;
	return trimmed.replace(/^thesis:/i, "thesis:");
}

function sanitizeRelationships(values: Iterable<string>): ConnectionRelationship[] | undefined {
	const seen = new Set<ConnectionRelationship>();
	const out: ConnectionRelationship[] = [];
	for (const raw of values) {
		const cleaned = raw.trim().toLowerCase();
		if (VALID_RELATIONSHIPS.has(cleaned)) {
			const rel = cleaned as ConnectionRelationship;
			if (!seen.has(rel)) {
				seen.add(rel);
				out.push(rel);
			}
		}
	}
	return out.length > 0 ? out : undefined;
}

function sanitizeHiddenAgents(values: Iterable<string>): string[] | undefined {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of values) {
		const cleaned = raw.trim().toLowerCase();
		if (AGENT_SLUG_RE.test(cleaned) && !seen.has(cleaned)) {
			seen.add(cleaned);
			out.push(cleaned);
		}
	}
	return out.length > 0 ? out : undefined;
}

function sanitizeSearchQuery(raw: string | null | undefined): string | undefined {
	if (!raw) return undefined;
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		const ch = raw[i];
		out += code < 0x20 || code === 0x7f || ch === "<" || ch === ">" ? " " : ch;
	}
	const cleaned = out.replace(/\s+/g, " ").trim().slice(0, MAX_SEARCH_QUERY_LEN).trim();
	return cleaned || undefined;
}

export function parseRouteState(pathname?: string, search?: string): RouteState {
	let resolvedPath = pathname;
	let resolvedSearch = search;

	if (resolvedPath === undefined) {
		resolvedPath = typeof window !== "undefined" ? window.location.pathname : "/";
		if (resolvedSearch === undefined) {
			resolvedSearch = typeof window !== "undefined" ? window.location.search : "";
		}
	} else if (resolvedSearch === undefined) {
		const withoutHash = stripHash(resolvedPath);
		const qIdx = withoutHash.indexOf("?");
		if (qIdx >= 0) {
			resolvedSearch = withoutHash.slice(qIdx);
			resolvedPath = withoutHash.slice(0, qIdx);
		} else {
			resolvedPath = withoutHash;
			resolvedSearch = "";
		}
	} else {
		resolvedPath = stripHash(resolvedPath);
		resolvedSearch = stripHash(resolvedSearch);
	}

	const cleanPath = resolvedPath.split("?")[0] ?? "/";
	const taskId = parseTaskIdFromURL(cleanPath);
	if (!taskId) {
		if (/^\/tasks(?:\/|$)/.test(cleanPath)) {
			return { taskId: null, isInvalidTaskPath: true };
		}
		return { taskId: null };
	}

	const params = new URLSearchParams(resolvedSearch);
	const state: RouteState = { taskId };

	if (params.get("mode") === "replay") {
		state.mode = "replay";
	}

	const step = parseNonNegInt(params.get("step"));
	if (step !== undefined) state.step = step;

	const round = parseRoundInt(params.get("round"));
	if (round !== undefined) state.round = round;

	const speedNum = parsePosInt(params.get("speed"));
	if (speedNum !== undefined && VALID_SPEEDS.has(speedNum)) {
		state.speed = speedNum as RouteReplaySpeed;
	}

	const thesis = parseEntityId(params.get("thesis"));
	if (thesis) state.thesis = thesis;

	const finding = parseEntityId(params.get("finding"));
	if (finding) state.finding = finding;

	const focus = parseFocusId(params.get("focus"));
	if (focus) state.focus = focus;

	const agentRaw = params.get("agent")?.trim().toLowerCase();
	if (agentRaw && AGENT_SLUG_RE.test(agentRaw)) {
		state.agent = agentRaw;
	}

	const tab = params.get("tab");
	if (tab === "summary" || tab === "graph") {
		state.tab = tab;
	}

	const relRaw = params.get("rel");
	if (relRaw) {
		const rel = sanitizeRelationships(relRaw.split(","));
		if (rel) state.rel = rel;
	}

	const linkedRaw = params.get("linked")?.trim().toLowerCase();
	if (linkedRaw === "1" || linkedRaw === "true") {
		state.linked = true;
	}

	const r = parseRoundInt(params.get("r"));
	if (r !== undefined) {
		state.r = r;
		const rm = params.get("rm");
		if (rm === "exact" || rm === "cumulative") {
			state.rm = rm;
		}
	}

	const hideRaw = params.get("hide");
	if (hideRaw) {
		const hide = sanitizeHiddenAgents(hideRaw.split(","));
		if (hide) state.hide = hide;
	}

	const q = sanitizeSearchQuery(params.get("q"));
	if (q) {
		state.q = q;
	}

	return state;
}

export function buildRouteURL(state: RouteState): string {
	if (!state.taskId || !isValidTaskId(state.taskId)) return "/";
	const params = new URLSearchParams();

	if (state.mode === "replay") params.set("mode", "replay");
	if (typeof state.step === "number" && Number.isSafeInteger(state.step) && state.step >= 0) {
		params.set("step", String(state.step));
	}
	if (
		typeof state.round === "number" &&
		Number.isSafeInteger(state.round) &&
		state.round >= 1 &&
		state.round <= MAX_ROUTE_ROUND
	) {
		params.set("round", String(state.round));
	}
	if (typeof state.speed === "number" && VALID_SPEEDS.has(state.speed) && state.speed !== DEFAULT_REPLAY_SPEED) {
		params.set("speed", String(state.speed));
	}

	const thesis = state.thesis ? parseEntityId(state.thesis) : undefined;
	if (thesis) params.set("thesis", thesis);

	const finding = state.finding ? parseEntityId(state.finding) : undefined;
	if (finding) params.set("finding", finding);

	const focus = state.focus ? parseFocusId(state.focus) : undefined;
	if (focus) params.set("focus", focus);

	const agent = state.agent?.trim().toLowerCase();
	if (agent && AGENT_SLUG_RE.test(agent)) params.set("agent", agent);

	if (state.tab === "summary" || state.tab === "graph") params.set("tab", state.tab);

	if (state.rel && state.rel.length > 0) {
		const rel = sanitizeRelationships(state.rel);
		if (rel) params.set("rel", rel.join(","));
	}

	if (state.linked === true) params.set("linked", "1");

	if (typeof state.r === "number" && Number.isSafeInteger(state.r) && state.r >= 1 && state.r <= MAX_ROUTE_ROUND) {
		params.set("r", String(state.r));
		if (state.rm === "cumulative") params.set("rm", "cumulative");
	}

	if (state.hide && state.hide.length > 0) {
		const hide = sanitizeHiddenAgents(state.hide);
		if (hide) params.set("hide", hide.join(","));
	}

	const q = sanitizeSearchQuery(state.q);
	if (q) params.set("q", q);

	const qs = params.toString();
	return qs ? `/tasks/${state.taskId}?${qs}` : `/tasks/${state.taskId}`;
}

export function syncRouteState(state: RouteState, replace = false): void {
	if (typeof window === "undefined") return;
	const target = buildRouteURL(state);
	const current = `${window.location.pathname}${window.location.search}`;
	if (current !== target) {
		try {
			if (replace) {
				window.history.replaceState(state, "", target);
			} else {
				window.history.pushState(state, "", target);
			}
		} catch {
			// Ignore SecurityError in throttled or sandboxed history contexts
		}
	}
}
