// ── Formatting Helpers ──────────────────────────────────────────────────────
// Display formatting for rounds, durations, tokens, status, and relative time.

import {
	isSafeHttpUrl as isSharedSafeHttpUrl,
	normalizeSafeHttpUrl as normalizeSharedSafeHttpUrl,
} from "../../../shared/url.js";
import type { InvestmentThesis } from "./types";

const HYPHENATED_COMPOUND_RE =
	/\b(near|medium|mid|long|short|cross|multi|single|inter|real|full|part|pre|post|non|for|co|self|high|low)_(term|agent|domain|border|market|time|ipo|money|seed|launch|profit|founder|risk|growth|margin|confidence)\b/gi;
const ACRONYM_SNAKE_RE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

export type DisplayThesisStatus = InvestmentThesis["status"] | "contested";

export function humanizeToken(raw: string, options?: { capitalize?: boolean }): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";

	const tokens = trimmed.split(/\s+/).map((token) => {
		if (/:\/\//.test(token) || /^www\./i.test(token)) return token;
		return token
			.replace(HYPHENATED_COMPOUND_RE, "$1-$2")
			.replace(ACRONYM_SNAKE_RE, (match) => match.replace(/_/g, "-"))
			.replace(/(?<=[A-Za-z0-9])_+(?=[A-Za-z0-9])/g, " ");
	});

	const cleaned = tokens.join(" ").replace(/\s+/g, " ").trim();
	if (!cleaned) return "";
	if (options?.capitalize) {
		return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
	}
	return cleaned;
}

export function getDisplayThesisStatus(thesis: Pick<InvestmentThesis, "status" | "votes">): DisplayThesisStatus {
	if (thesis.status === "proposed" && Array.isArray(thesis.votes) && thesis.votes.some((v) => v.vote === "challenge")) {
		return "contested";
	}
	return thesis.status;
}

export function roundName(n: number): string {
	return `Round ${n}`;
}

export function timeAgo(iso: string, now = Date.now()): string {
	const ts = new Date(iso).getTime();
	if (Number.isNaN(ts)) return "";
	const diff = now - ts;
	if (diff < 5_000) return "just now";
	const sec = Math.floor(diff / 1000);
	if (sec < 60) return `${sec}s ago`;
	const min = Math.floor(sec / 60);
	if (min < 60) return `${min}m ago`;
	const hr = Math.floor(min / 60);
	if (hr < 24) return `${hr}h ago`;
	const days = Math.floor(hr / 24);
	if (days < 30) return `${days}d ago`;
	const months = Math.floor(days / 30);
	if (months < 12) return `${months}mo ago`;
	return new Intl.DateTimeFormat("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
	}).format(new Date(ts));
}

export function formatDuration(startIso: string | null, endIso: string | null): string {
	if (!startIso || !endIso) return "";
	const start = new Date(startIso).getTime();
	const end = new Date(endIso).getTime();
	if (Number.isNaN(start) || Number.isNaN(end) || end < start) return "";
	const totalSecs = Math.floor((end - start) / 1000);
	const hrs = Math.floor(totalSecs / 3600);
	const mins = Math.floor((totalSecs % 3600) / 60);
	const secs = totalSecs % 60;
	if (hrs > 0) return `${hrs}h ${mins}m`;
	if (mins > 0) return `${mins}m ${secs}s`;
	return `${secs}s`;
}

export function formatClockMs(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0:00";
	const totalSecs = Math.floor(ms / 1000);
	const mins = Math.floor(totalSecs / 60);
	const secs = totalSecs % 60;
	return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function pct(ratio: number): number {
	if (!Number.isFinite(ratio)) return 0;
	return Math.round(Math.max(0, Math.min(1, ratio)) * 100);
}

export function pctLabel(ratio: number): string {
	return `${pct(ratio)}%`;
}

export function normalizeSafeHttpUrl(url?: string | null): string | undefined {
	if (typeof url !== "string") return undefined;
	return normalizeSharedSafeHttpUrl(url);
}

export function isSafeHttpUrl(url?: string | null): url is string {
	return typeof url === "string" && isSharedSafeHttpUrl(url);
}

const OPAQUE_HEX_SEGMENT_RE = /^[0-9a-f]{16,}$/i;
const NUMERIC_SEGMENT_RE = /^\d+(?:\.(?:cms|html?|php|aspx?))?$/i;
const GENERIC_PATH_CONTAINER_RE =
	/^(?:articleshow|article|news|story|stories|post|posts|blog|p|c|id|item|detail|details)$/i;

function isDescriptiveSlug(segment: string): boolean {
	return /[a-z]/i.test(segment) && segment.length >= 4 && !GENERIC_PATH_CONTAINER_RE.test(segment);
}

export function formatSourceDisplayTitle(title: string | undefined, url: string): string {
	const trimmedTitle = title?.trim() ?? "";
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		return trimmedTitle || url;
	}

	const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
	if (!hostname) return trimmedTitle || url;

	if (trimmedTitle) {
		const normalizedTitle = trimmedTitle
			.toLowerCase()
			.replace(/^https?:\/\//, "")
			.replace(/^www\./, "")
			.replace(/\/+$/, "");
		const isBareHostname =
			normalizedTitle === hostname || (normalizedTitle.includes(".") && hostname.endsWith(`.${normalizedTitle}`));
		if (!isBareHostname) {
			return trimmedTitle;
		}
	}

	const segments = parsed.pathname
		.split("/")
		.filter(Boolean)
		.map((seg) => {
			try {
				return decodeURIComponent(seg);
			} catch {
				return seg;
			}
		});

	while (segments.length > 1) {
		const last = segments[segments.length - 1];
		const prev = segments[segments.length - 2];
		const isTrailingNoise =
			OPAQUE_HEX_SEGMENT_RE.test(last) ||
			(NUMERIC_SEGMENT_RE.test(last) && isDescriptiveSlug(prev)) ||
			(NUMERIC_SEGMENT_RE.test(last) &&
				prev.toLowerCase() === "articleshow" &&
				segments.length > 2 &&
				isDescriptiveSlug(segments[segments.length - 3]));
		if (!isTrailingNoise) break;
		segments.pop();
		if (segments.length > 1 && segments[segments.length - 1].toLowerCase() === "articleshow") {
			segments.pop();
		}
	}

	if (segments.length === 0) return hostname;

	const joined = segments.join("/");
	const full = `${hostname}/${joined}`;
	if (segments.length <= 2 || full.length <= 48) {
		return full;
	}
	return `${hostname}/…/${segments[segments.length - 1]}`;
}

export function truncateExcerpt(text: string, maxChars: number): string {
	const cleaned = text.replace(/\s+/g, " ").trim();
	if (cleaned.length <= maxChars || maxChars <= 1) return cleaned;
	const slice = cleaned.slice(0, maxChars);
	const boundary = slice.lastIndexOf(" ");
	const cut = boundary > Math.floor(maxChars * 0.6) ? slice.slice(0, boundary) : slice;
	return `${cut.replace(/[\s,;:–—-]+$/, "")}…`;
}
