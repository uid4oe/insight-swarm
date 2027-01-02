import { describe, expect, it } from 'vitest';
import { extractJson, stripCodeFences } from './utils.js';

describe('stripCodeFences', () => {
	it('strips ```json fences', () => {
		expect(stripCodeFences('```json\n{"a": 1}\n```')).toBe('{"a": 1}');
	});

	it('strips plain ``` fences (case-insensitive)', () => {
		expect(stripCodeFences('```JSON\n[1, 2, 3]\n```')).toBe('[1, 2, 3]');
		expect(stripCodeFences('```\nhello\n```')).toBe('hello');
	});

	it('returns unfenced text trimmed', () => {
		expect(stripCodeFences('  {"ok": true}  ')).toBe('{"ok": true}');
	});
});

describe('extractJson', () => {
	it('extracts JSON object wrapped in prose', () => {
		const raw = 'Here is the summary:\n{"headline": "Strong buy", "items": [1, 2]}\nHope this helps!';
		expect(extractJson(raw)).toBe('{"headline": "Strong buy", "items": [1, 2]}');
	});

	it('extracts JSON array when array starts first', () => {
		const raw = 'Output: [{"id": 1}, {"id": 2}] done.';
		expect(extractJson(raw)).toBe('[{"id": 1}, {"id": 2}]');
	});

	it('strips fences and extracts JSON together', () => {
		const raw = '```json\n{"nested": {"k": "v"}}\n```';
		expect(extractJson(raw)).toBe('{"nested": {"k": "v"}}');
	});

	it('returns trimmed text when no JSON delimiters exist', () => {
		expect(extractJson('no json here')).toBe('no json here');
	});
});
