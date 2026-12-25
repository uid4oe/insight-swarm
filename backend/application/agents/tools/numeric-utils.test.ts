import { describe, expect, it } from 'vitest';
import { extractDollarAmounts, formatDollarAmount, isValueGrounded } from './numeric-utils.js';

describe('extractDollarAmounts', () => {
	it('extracts simple dollar amounts', () => {
		expect(extractDollarAmounts('Revenue was $8.30')).toEqual([8.3]);
		expect(extractDollarAmounts('Price: $34')).toEqual([34]);
	});

	it('extracts amounts with magnitude suffixes including trillions and spaced units', () => {
		expect(extractDollarAmounts('$69.5 billion')).toEqual([69_500_000_000]);
		expect(extractDollarAmounts('$5bn')).toEqual([5_000_000_000]);
		expect(extractDollarAmounts('$5 B')).toEqual([5_000_000_000]);
		expect(extractDollarAmounts('$392 million')).toEqual([392_000_000]);
		expect(extractDollarAmounts('$5 M')).toEqual([5_000_000]);
		expect(extractDollarAmounts('$5tn')).toEqual([5_000_000_000_000]);
		expect(extractDollarAmounts('$5 tn')).toEqual([5_000_000_000_000]);
		expect(extractDollarAmounts('$2.5 trillion')).toEqual([2_500_000_000_000]);
		expect(extractDollarAmounts('$5k')).toEqual([5_000]);
	});

	it('does not treat unrelated following words starting with b/m/t/k as suffixes', () => {
		expect(extractDollarAmounts('$5 buy rating')).toEqual([5]);
		expect(extractDollarAmounts('$10 market target')).toEqual([10]);
	});

	it('extracts single-letter suffixes', () => {
		expect(extractDollarAmounts('$5B')).toEqual([5_000_000_000]);
		expect(extractDollarAmounts('$5M')).toEqual([5_000_000]);
		expect(extractDollarAmounts('$5T')).toEqual([5_000_000_000_000]);
		expect(extractDollarAmounts('$5K')).toEqual([5_000]);
	});

	it('extracts amounts with commas', () => {
		expect(extractDollarAmounts('$1,000,000')).toEqual([1_000_000]);
	});

	it('extracts shared-suffix ranges cleanly without emitting bare left endpoints', () => {
		expect(extractDollarAmounts('$40-$41 billion')).toEqual([40_000_000_000, 41_000_000_000]);
		expect(extractDollarAmounts('$40-$41 B')).toEqual([40_000_000_000, 41_000_000_000]);
		expect(extractDollarAmounts('$1.5–$2.0M')).toEqual([1_500_000, 2_000_000]);
		expect(extractDollarAmounts('$1.5-$2.0B')).toEqual([1_500_000_000, 2_000_000_000]);
		expect(extractDollarAmounts('$10–$12M')).toEqual([10_000_000, 12_000_000]);
		expect(extractDollarAmounts('$500k-$750k')).toEqual([500_000, 750_000]);
		expect(extractDollarAmounts('$5M-$1B')).toEqual([5_000_000, 1_000_000_000]);
		expect(extractDollarAmounts('Revenue rose from $10–$12M to $50M with $1.5-$2.0B TAM and $34 ARPU')).toEqual([
			10_000_000, 12_000_000, 50_000_000, 1_500_000_000, 2_000_000_000, 34,
		]);
	});

	it('does not misparse bare numbers following a scaled dollar amount and dash as dollars', () => {
		expect(extractDollarAmounts('$19.4B — 2026 forecast')).toEqual([19_400_000_000]);
		expect(extractDollarAmounts('$159B - 17% growth')).toEqual([159_000_000_000]);
		expect(extractDollarAmounts('$5M – 2025 actuals vs $8M – 2026 guidance')).toEqual([5_000_000, 8_000_000]);
	});

	it('extracts multiple amounts from text', () => {
		const result = extractDollarAmounts('Revenue was $5M with costs of $3M');
		expect(result).toContain(5_000_000);
		expect(result).toContain(3_000_000);
	});

	it('returns empty array when no amounts found', () => {
		expect(extractDollarAmounts('no dollar amounts here')).toEqual([]);
	});

	it('deduplicates amounts', () => {
		const result = extractDollarAmounts('$5M... again $5M');
		expect(result).toEqual([5_000_000]);
	});
});

describe('formatDollarAmount', () => {
	it('formats trillions', () => {
		expect(formatDollarAmount(5_000_000_000_000)).toBe('$5.0T');
		expect(formatDollarAmount(1_250_000_000_000)).toBe('$1.3T');
	});

	it('formats billions', () => {
		expect(formatDollarAmount(5_000_000_000)).toBe('$5.0B');
		expect(formatDollarAmount(1_200_000_000)).toBe('$1.2B');
	});

	it('formats millions', () => {
		expect(formatDollarAmount(5_000_000)).toBe('$5.0M');
		expect(formatDollarAmount(392_000_000)).toBe('$392.0M');
	});

	it('formats thousands', () => {
		expect(formatDollarAmount(5_000)).toBe('$5.0K');
		expect(formatDollarAmount(1_500)).toBe('$1.5K');
	});

	it('formats small amounts', () => {
		expect(formatDollarAmount(42)).toBe('$42');
		expect(formatDollarAmount(0)).toBe('$0');
	});
});

describe('isValueGrounded', () => {
	it('returns true when value is within tolerance', () => {
		expect(isValueGrounded(100, [100])).toBe(true);
		expect(isValueGrounded(110, [100])).toBe(true); // 10% diff, within 15%
		expect(isValueGrounded(90, [100])).toBe(true);
	});

	it('returns false when value is outside tolerance', () => {
		expect(isValueGrounded(120, [100])).toBe(false); // 20% diff
		expect(isValueGrounded(80, [100])).toBe(false);
	});

	it('handles zero values', () => {
		expect(isValueGrounded(0, [0])).toBe(true);
		expect(isValueGrounded(0, [100])).toBe(false);
		expect(isValueGrounded(100, [0])).toBe(false);
	});

	it('checks against multiple reference values', () => {
		expect(isValueGrounded(50, [10, 20, 50])).toBe(true);
		expect(isValueGrounded(50, [10, 20, 30])).toBe(false);
	});

	it('respects custom tolerance', () => {
		expect(isValueGrounded(110, [100], 0.05)).toBe(false); // 10% diff, 5% tolerance
		expect(isValueGrounded(103, [100], 0.05)).toBe(true);
	});
});
