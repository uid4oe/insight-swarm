// ── Numeric Utilities ──────────────────────────────────────────────────────
// Shared helpers for extracting and validating numeric data from text.
// Used by both knowledge-tools and collaboration-tools for grounding checks.

const UNIT_PATTERN = '(?:billion|bn|million|mn|trillion|tn|thousand|k|B|M|T|K)';
// Match ranges first so shared-suffix ranges like "$40-$41 billion" consume both endpoints
// together instead of emitting a bare "$40" alongside the scaled values.
const DOLLAR_TOKEN_RE = new RegExp(
	`(\\$[\\d,]+(?:\\.\\d+)?(?:\\s*${UNIT_PATTERN}\\b)?)\\s*[-–—]\\s*(\\$?[\\d,]+(?:\\.\\d+)?(?:\\s*${UNIT_PATTERN}\\b)?)|(\\$[\\d,]+(?:\\.\\d+)?(?:\\s*${UNIT_PATTERN}\\b)?)`,
	'gi',
);
const TRAILING_UNIT_RE = new RegExp(`(${UNIT_PATTERN})\\s*$`, 'i');

/**
 * Extract dollar amounts from text.
 * Handles: $8.30, $34, $69.5 billion, $5bn, $5k, $392 million, $5B, $5M, $5T
 * Also handles ranges like "$40-$41 billion" and "$1.5-$2.0B" without emitting spurious bare values.
 */
export function extractDollarAmounts(text: string): number[] {
	const amounts: number[] = [];

	for (const match of text.matchAll(DOLLAR_TOKEN_RE)) {
		const [, rangeLeft, rangeRight, single] = match;
		if (rangeLeft && rangeRight) {
			const rightUnit = rangeRight.match(TRAILING_UNIT_RE)?.[1];
			const leftHasUnit = TRAILING_UNIT_RE.test(rangeLeft);
			const leftRaw = !leftHasUnit && rightUnit ? `${rangeLeft} ${rightUnit}` : rangeLeft;

			const leftParsed = parseDollarMatch(leftRaw);
			if (leftParsed !== null) amounts.push(leftParsed);

			// Only treat the right token as a dollar amount when it is an explicit currency/unit
			// token or shares a scale with an unscaled left token (e.g. "$40-$41 billion", "$10-12"),
			// not bare numbers after a dash in prose like "$19.4B — 2026 forecast" or "$159B - 17% growth".
			const isValidRightDollar = !leftHasUnit || rangeRight.startsWith('$') || Boolean(rightUnit);
			if (isValidRightDollar) {
				const rightRaw = rangeRight.startsWith('$') ? rangeRight : `$${rangeRight}`;
				const rightParsed = parseDollarMatch(rightRaw);
				if (rightParsed !== null) amounts.push(rightParsed);
			}
		} else if (single) {
			const parsed = parseDollarMatch(single);
			if (parsed !== null) amounts.push(parsed);
		}
	}

	return [...new Set(amounts)];
}

/** Parse a single dollar match string into a number, applying magnitude multipliers. */
function parseDollarMatch(raw: string): number | null {
	const cleaned = raw.replace(/[$,]/g, '').trim();
	const num = Number.parseFloat(cleaned);
	if (Number.isNaN(num)) return null;

	const lower = cleaned.toLowerCase();
	if (/(?:trillion|tn|\d\s*t)$/.test(lower)) return num * 1_000_000_000_000;
	if (/(?:billion|bn|\d\s*b)$/.test(lower)) return num * 1_000_000_000;
	if (/(?:million|mn|\d\s*m)$/.test(lower)) return num * 1_000_000;
	if (/(?:thousand|\d\s*k)$/.test(lower)) return num * 1_000;
	return num;
}

/** Format a dollar amount into a compact display string (e.g. $1.2T, $1.2B, $5.0M, $3.5K). */
export function formatDollarAmount(amount: number): string {
	if (amount >= 1_000_000_000_000) return `$${(amount / 1_000_000_000_000).toFixed(1)}T`;
	if (amount >= 1_000_000_000) return `$${(amount / 1_000_000_000).toFixed(1)}B`;
	if (amount >= 1_000_000) return `$${(amount / 1_000_000).toFixed(1)}M`;
	if (amount >= 1_000) return `$${(amount / 1_000).toFixed(1)}K`;
	return `$${amount}`;
}

export function isValueGrounded(value: number, referenceValues: number[], tolerance = 0.15): boolean {
	return referenceValues.some((ref) => {
		if (ref === 0 && value === 0) return true;
		if (ref === 0) return false;
		const ratio = value / ref;
		return ratio >= 1 - tolerance && ratio <= 1 + tolerance;
	});
}
