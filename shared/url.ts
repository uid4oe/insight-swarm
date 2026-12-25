// ── Safe HTTP(S) URL Validation ──────────────────────────────────────────────
// Shared between backend and frontend to prevent protocol-injection (javascript:,
// data:, file:, vbscript:) and ASCII control-character smuggling that WHATWG
// `new URL()` otherwise strips silently.

/** Returns true if the string contains any ASCII control character (0x00-0x1F or 0x7F). */
export function hasAsciiControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

/**
 * Validate and normalize an HTTP(S) URL.
 * Returns the trimmed URL when valid, or `undefined` when empty, containing
 * ASCII control characters, missing an explicit `//` authority separator,
 * unparseable, missing a hostname, or using a non-http(s) protocol.
 */
export function normalizeSafeHttpUrl(url: string): string | undefined {
	if (typeof url !== 'string' || hasAsciiControlChars(url)) return undefined;

	const trimmed = url.trim();
	if (trimmed.length === 0) return undefined;
	if (!/^https?:\/\//i.test(trimmed)) return undefined;

	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
		if (parsed.hostname.length === 0) return undefined;
		return trimmed;
	} catch {
		return undefined;
	}
}

/** Returns true only for parseable HTTP(S) URLs with a hostname and no ASCII control characters. */
export function isSafeHttpUrl(url: string): boolean {
	return normalizeSafeHttpUrl(url) !== undefined;
}
