import { resolveFindingUuidMentions } from "../../lib/emergence-analytics";
import type { Finding } from "../../lib/types";

const AUTO_PREFIX_RE = /^\[[^\]]+\]\s*"[^"]+"\s*[—–-]\s*/;
const TERMINAL_PUNCT_RE = /[.!?…]["')\]”’]*$/;
const TRAILING_DANGLING_PUNCT_RE = /[,;:\-–—([“"']+$/;
const CLIPPED_SINGLE_LETTER_RE = /\s+[a-z]$/;
const INITIALS_ABBREV_RE = /(?:^|[\s([“"'])[A-Z](?:\.[A-Z])*\.$/;
const WORD_ABBREV_RE =
	/(?:^|[\s([“"'])(?:Inc|Corp|Ltd|Co|vs|etc|e\.g|i\.e|Dr|Mr|Mrs|Ms|St|No|approx|est|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec)\.$/i;

function normalizeSpaces(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

export function stripEvidencePrefix(raw: string): string {
	return raw.replace(AUTO_PREFIX_RE, "");
}

export function cleanExcerpt(text: string, maxLen = 200): string {
	const normalized = normalizeSpaces(text);
	if (normalized.length <= maxLen) return normalized;

	const window = normalized.slice(0, maxLen + 1);
	let sentenceEnd = -1;
	const sentenceRe = /[.!?]["')\]”’]*(?=\s|$)/g;
	for (const match of window.matchAll(sentenceRe)) {
		const matchIdx = match.index ?? 0;
		const endIdx = matchIdx + match[0].length;
		if (endIdx < 70 || endIdx > maxLen) continue;
		if (match[0].startsWith(".")) {
			const before = normalized.slice(0, matchIdx + 1);
			if (INITIALS_ABBREV_RE.test(before) || WORD_ABBREV_RE.test(before)) continue;
			const after = normalized.slice(endIdx).trimStart();
			if (after.length > 0 && /^[a-z]/.test(after)) continue;
		}
		sentenceEnd = endIdx;
	}
	if (sentenceEnd !== -1) {
		return normalized.slice(0, sentenceEnd).trim();
	}

	const slice = normalized.slice(0, maxLen);
	const lastSpace = slice.lastIndexOf(" ");
	const boundary = lastSpace >= Math.floor(maxLen * 0.5) ? slice.slice(0, lastSpace) : slice;
	const cleaned = boundary.trimEnd().replace(TRAILING_DANGLING_PUNCT_RE, "").trimEnd();
	return cleaned ? `${cleaned}…` : `${slice.trimEnd()}…`;
}

export function isDescriptionPrefix(reasoning: string, finding?: Finding): boolean {
	if (!finding?.description) return false;
	const body = normalizeSpaces(stripEvidencePrefix(reasoning));
	const desc = normalizeSpaces(finding.description);
	return body.length >= 24 && desc.startsWith(body);
}

export function repairTruncatedText(raw: string, maxLen = 220): string {
	if (!raw) return "";
	const hadTrailingSpace = /\s+$/.test(raw);
	const trimmed = normalizeSpaces(raw);
	if (!trimmed) return "";

	if (TERMINAL_PUNCT_RE.test(trimmed)) {
		return trimmed.length > maxLen ? cleanExcerpt(trimmed, maxLen) : trimmed;
	}

	const hasTrailingDanglingPunct = TRAILING_DANGLING_PUNCT_RE.test(trimmed);
	const hasClippedSingleLetter = CLIPPED_SINGLE_LETTER_RE.test(trimmed);
	const looksFixedSlice = raw.length >= 138 && raw.length <= 165;

	if (hadTrailingSpace || hasTrailingDanglingPunct) {
		const base = trimmed.replace(TRAILING_DANGLING_PUNCT_RE, "").trimEnd();
		const excerpted = base.length > maxLen ? cleanExcerpt(base, maxLen) : `${base}…`;
		return excerpted;
	}

	if (hasClippedSingleLetter || looksFixedSlice) {
		const withoutLastToken = trimmed.replace(/\s+\S+$/, "").trimEnd();
		const base = (withoutLastToken || trimmed).replace(TRAILING_DANGLING_PUNCT_RE, "").trimEnd();
		return base.length > maxLen ? cleanExcerpt(base, maxLen) : `${base}…`;
	}

	return trimmed.length > maxLen ? cleanExcerpt(trimmed, maxLen) : trimmed;
}

export function cleanEvidenceReasoning(
	reasoning: string,
	finding?: Finding,
	allFindings: Finding[] = [],
	findingIndexMap?: Map<string, number>,
): string {
	if (!reasoning) return "";
	const resolved = resolveFindingUuidMentions(reasoning, allFindings, findingIndexMap);
	const body = finding ? stripEvidencePrefix(resolved) : resolved;

	if (finding?.description) {
		const bodyNorm = normalizeSpaces(body);
		const descNorm = normalizeSpaces(resolveFindingUuidMentions(finding.description, allFindings, findingIndexMap));
		if (bodyNorm.length >= 24 && descNorm.startsWith(bodyNorm)) {
			if (bodyNorm.length >= descNorm.length) return descNorm;
			return cleanExcerpt(descNorm, 200);
		}
	}

	return repairTruncatedText(body, 220);
}
