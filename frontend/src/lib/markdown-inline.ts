import { normalizeSafeHttpUrl } from "./format";

export const BARE_URL_TRAILING_PUNCT_RE = /[.,;:!?]+$/;

const INLINE_MARKDOWN_RE =
	/(\\([\\`*_[\](){}#+\-!|~<>:/])|\[([^\]]+)\]\(([a-zA-Z][a-zA-Z0-9+.-]*:[^\s)]*)\)|([hH][tT][tT][pP][sS]?:\/\/[^\s<>()]+)|\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`)/g;

export interface ValidatedLink {
	label: string;
	href: string;
}

export interface ValidatedBareUrl {
	href: string;
	trailing: string;
}

export type InlineMarkdownToken =
	| { kind: "text"; text: string }
	| { kind: "escape"; text: string }
	| { kind: "link"; label: string; href: string; bare: boolean }
	| { kind: "bold"; text: string }
	| { kind: "italic"; text: string }
	| { kind: "code"; text: string };

function pushText(tokens: InlineMarkdownToken[], text: string): void {
	if (!text) return;
	const last = tokens[tokens.length - 1];
	if (last && last.kind === "text") {
		last.text += text;
		return;
	}
	tokens.push({ kind: "text", text });
}

/** Validate a Markdown `[label](url)` candidate with `isSafeHttpUrl` rules. */
export function parseInlineLinkToken(label: string, rawUrl: string): ValidatedLink | null {
	const href = normalizeSafeHttpUrl(rawUrl);
	if (!href) return null;
	return { label, href };
}

/** Strip trailing sentence punctuation from a bare URL candidate and validate it. */
export function parseBareUrlToken(rawUrl: string): ValidatedBareUrl | null {
	const cleanUrl = rawUrl.replace(BARE_URL_TRAILING_PUNCT_RE, "");
	const trailing = rawUrl.slice(cleanUrl.length);
	const href = normalizeSafeHttpUrl(cleanUrl);
	if (!href) return null;
	return { href, trailing };
}

/** Tokenize inline Markdown (escapes, validated links, bare URLs, bold, italic, code) safely. */
export function tokenizeInlineMarkdown(text: string): InlineMarkdownToken[] {
	if (!text) return [];
	const tokens: InlineMarkdownToken[] = [];
	let lastIndex = 0;

	for (const match of text.matchAll(INLINE_MARKDOWN_RE)) {
		const idx = match.index ?? 0;
		if (idx > lastIndex) {
			pushText(tokens, text.slice(lastIndex, idx));
		}

		if (match[2]) {
			tokens.push({ kind: "escape", text: match[2] });
		} else if (match[3] && match[4]) {
			const parsed = parseInlineLinkToken(match[3], match[4]);
			if (parsed) {
				tokens.push({ kind: "link", label: parsed.label, href: parsed.href, bare: false });
			} else {
				pushText(tokens, match[0]);
			}
		} else if (match[5]) {
			const parsed = parseBareUrlToken(match[5]);
			if (parsed) {
				tokens.push({ kind: "link", label: parsed.href, href: parsed.href, bare: true });
				if (parsed.trailing) pushText(tokens, parsed.trailing);
			} else {
				pushText(tokens, match[0]);
			}
		} else if (match[6]) {
			tokens.push({ kind: "bold", text: match[6] });
		} else if (match[7]) {
			tokens.push({ kind: "italic", text: match[7] });
		} else if (match[8]) {
			tokens.push({ kind: "code", text: match[8] });
		}

		lastIndex = idx + match[0].length;
	}

	if (lastIndex < text.length) {
		pushText(tokens, text.slice(lastIndex));
	}

	return tokens;
}
