import { describe, expect, it } from 'vitest';
import { hasAsciiControlChars, isSafeHttpUrl, normalizeSafeHttpUrl } from './url.js';

describe('hasAsciiControlChars', () => {
	it('detects C0 control characters and DEL', () => {
		expect(hasAsciiControlChars('\u0000')).toBe(true);
		expect(hasAsciiControlChars('\t')).toBe(true);
		expect(hasAsciiControlChars('\n')).toBe(true);
		expect(hasAsciiControlChars('\r')).toBe(true);
		expect(hasAsciiControlChars('\u001f')).toBe(true);
		expect(hasAsciiControlChars('\u007f')).toBe(true);
		expect(hasAsciiControlChars('https://example.com/\npath')).toBe(true);
	});

	it('returns false for printable ASCII and unicode text', () => {
		expect(hasAsciiControlChars('https://example.com/path?q=hello%20world')).toBe(false);
		expect(hasAsciiControlChars('  https://example.com  ')).toBe(false);
		expect(hasAsciiControlChars('https://example.com/café')).toBe(false);
	});
});

describe('isSafeHttpUrl', () => {
	it('accepts valid http and https URLs', () => {
		expect(isSafeHttpUrl('https://example.com')).toBe(true);
		expect(isSafeHttpUrl('http://example.com')).toBe(true);
		expect(isSafeHttpUrl('https://sub.example.com:8443/path/to/page?a=1&b=2#section')).toBe(true);
		expect(isSafeHttpUrl('HTTPS://EXAMPLE.COM/CaseSensitive')).toBe(true);
		expect(isSafeHttpUrl('http://[::1]:8080/health')).toBe(true);
		expect(isSafeHttpUrl('  https://example.com/trimmed  ')).toBe(true);
	});

	it('rejects empty and whitespace-only strings', () => {
		expect(isSafeHttpUrl('')).toBe(false);
		expect(isSafeHttpUrl('   ')).toBe(false);
	});

	it('rejects ASCII control characters before URL parsing strips them', () => {
		expect(isSafeHttpUrl('\thttps://example.com')).toBe(false);
		expect(isSafeHttpUrl('https://example.com\r\n')).toBe(false);
		expect(isSafeHttpUrl('https://example.com\n')).toBe(false);
		expect(isSafeHttpUrl('https://example.com/\tpath')).toBe(false);
		expect(isSafeHttpUrl('https://example.com/\u0000')).toBe(false);
		expect(isSafeHttpUrl('https://example.com/\u001f')).toBe(false);
		expect(isSafeHttpUrl('https://example.com/\u007f')).toBe(false);
		expect(isSafeHttpUrl('java\tscript:alert(1)')).toBe(false);
		expect(isSafeHttpUrl('ht\ntps://example.com')).toBe(false);
	});

	it('rejects non-http(s) protocols', () => {
		expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
		expect(isSafeHttpUrl('JAVASCRIPT:alert(1)')).toBe(false);
		expect(isSafeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
		expect(isSafeHttpUrl('vbscript:msgbox(1)')).toBe(false);
		expect(isSafeHttpUrl('file:///etc/passwd')).toBe(false);
		expect(isSafeHttpUrl('ftp://example.com/file.txt')).toBe(false);
		expect(isSafeHttpUrl('mailto:user@example.com')).toBe(false);
		expect(isSafeHttpUrl('blob:https://example.com/550e8400-e29b-41d4-a716-446655440000')).toBe(false);
	});

	it('rejects http(s) URLs missing an explicit // authority separator', () => {
		expect(isSafeHttpUrl('https:/api/tasks')).toBe(false);
		expect(isSafeHttpUrl('https:../foo')).toBe(false);
		expect(isSafeHttpUrl('http:/admin')).toBe(false);
		expect(isSafeHttpUrl('https:\\\\evil.example.com')).toBe(false);
		expect(isSafeHttpUrl('https:/\\evil.example.com')).toBe(false);
		expect(isSafeHttpUrl('https:example.com/path')).toBe(false);
		expect(isSafeHttpUrl('HTTP:/admin')).toBe(false);
	});

	it('rejects unparseable, relative, and empty-hostname URLs', () => {
		expect(isSafeHttpUrl('not a url')).toBe(false);
		expect(isSafeHttpUrl('example.com/path')).toBe(false);
		expect(isSafeHttpUrl('/relative/path')).toBe(false);
		expect(isSafeHttpUrl('//example.com/protocol-relative')).toBe(false);
		expect(isSafeHttpUrl('http://')).toBe(false);
		expect(isSafeHttpUrl('https://')).toBe(false);
		expect(isSafeHttpUrl('https://:8080/path')).toBe(false);
		expect(isSafeHttpUrl('https://exa mple.com')).toBe(false);
	});
});

describe('normalizeSafeHttpUrl', () => {
	it('returns trimmed URL while preserving exact path formatting', () => {
		expect(normalizeSafeHttpUrl('https://example.com')).toBe('https://example.com');
		expect(normalizeSafeHttpUrl('  https://example.com/report?id=42  ')).toBe('https://example.com/report?id=42');
	});

	it('returns undefined for unsafe or invalid URLs', () => {
		expect(normalizeSafeHttpUrl('')).toBeUndefined();
		expect(normalizeSafeHttpUrl('javascript:alert(1)')).toBeUndefined();
		expect(normalizeSafeHttpUrl('https://example.com/\nfoo')).toBeUndefined();
		expect(normalizeSafeHttpUrl('file:///etc/passwd')).toBeUndefined();
		expect(normalizeSafeHttpUrl('https:/api/tasks')).toBeUndefined();
		expect(normalizeSafeHttpUrl('https:../foo')).toBeUndefined();
		expect(normalizeSafeHttpUrl('http:/admin')).toBeUndefined();
		expect(normalizeSafeHttpUrl('https:\\\\evil.example.com')).toBeUndefined();
	});
});
