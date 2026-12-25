import { describe, expect, it } from "vitest";
import { parseBareUrlToken, parseInlineLinkToken, tokenizeInlineMarkdown } from "./markdown-inline";

describe("markdown-inline", () => {
	it("validates Markdown link tokens and rejects unsafe or malformed URLs", () => {
		expect(parseInlineLinkToken("SEC 10-K", "https://sec.example.com/filing?id=1")).toEqual({
			label: "SEC 10-K",
			href: "https://sec.example.com/filing?id=1",
		});
		expect(parseInlineLinkToken("HTTP", "http://example.com/a")).toEqual({
			label: "HTTP",
			href: "http://example.com/a",
		});
		expect(parseInlineLinkToken("Empty host", "https://")).toBeNull();
		expect(parseInlineLinkToken("Bad host", "https://[")).toBeNull();
		expect(parseInlineLinkToken("JS", "javascript:alert(1)")).toBeNull();
		expect(parseInlineLinkToken("Data", "data:text/html,<script>alert(1)</script>")).toBeNull();
		expect(parseInlineLinkToken("VB", "vbscript:msgbox(1)")).toBeNull();
		expect(parseInlineLinkToken("Control", "https://example.com/\0bad")).toBeNull();
		expect(parseInlineLinkToken("Relative path", "https:/api/tasks")).toBeNull();
		expect(parseInlineLinkToken("Relative parent", "https:../foo")).toBeNull();
		expect(parseInlineLinkToken("HTTP relative", "http:/admin")).toBeNull();
		expect(parseInlineLinkToken("Backslash authority", "https:\\\\evil.example.com")).toBeNull();
	});

	it("validates bare URLs while stripping trailing sentence punctuation", () => {
		expect(parseBareUrlToken("https://example.com/report.")).toEqual({
			href: "https://example.com/report",
			trailing: ".",
		});
		expect(parseBareUrlToken("https://example.com/report,;?!")).toEqual({
			href: "https://example.com/report",
			trailing: ",;?!",
		});
		expect(parseBareUrlToken("https://.")).toBeNull();
		expect(parseBareUrlToken("https://[")).toBeNull();
		expect(parseBareUrlToken("https://example.com/\0bad")).toBeNull();
	});

	it("tokenizes full inline Markdown including escapes, formatting, and validated links", () => {
		expect(tokenizeInlineMarkdown("")).toEqual([]);

		const tokens = tokenizeInlineMarkdown(
			"**Bold** *italic* `code` [Valid](https://example.com) [Bad](https://) https://sec.example.com/10k, https://[",
		);
		expect(tokens).toEqual([
			{ kind: "bold", text: "Bold" },
			{ kind: "text", text: " " },
			{ kind: "italic", text: "italic" },
			{ kind: "text", text: " " },
			{ kind: "code", text: "code" },
			{ kind: "text", text: " " },
			{ kind: "link", label: "Valid", href: "https://example.com", bare: false },
			{ kind: "text", text: " [Bad](https://) " },
			{ kind: "link", label: "https://sec.example.com/10k", href: "https://sec.example.com/10k", bare: true },
			{ kind: "text", text: ", https://[" },
		]);

		// Preserves backslash escapes from offline-followup without linkifying escaped URLs
		const escaped = tokenizeInlineMarkdown("\\[click\\]\\(https\\://evil.example.com\\)");
		expect(escaped.some((t) => t.kind === "link")).toBe(false);
		expect(escaped.map((t) => ("text" in t ? t.text : "")).join("")).toBe("[click](https://evil.example.com)");

		// Code spans protect URLs inside backticks; non-scheme parentheticals preserve bold formatting
		expect(tokenizeInlineMarkdown("`https://example.com` and [**Q1**](note)")).toEqual([
			{ kind: "code", text: "https://example.com" },
			{ kind: "text", text: " and [" },
			{ kind: "bold", text: "Q1" },
			{ kind: "text", text: "](note)" },
		]);

		// Smuggled nested URLs inside unsafe protocols degrade to plain text without linkifying
		expect(
			tokenizeInlineMarkdown(
				"[smuggled](javascript:https://evil.example.com) [d](data:text/html,https://evil.example.com)",
			),
		).toEqual([
			{
				kind: "text",
				text: "[smuggled](javascript:https://evil.example.com) [d](data:text/html,https://evil.example.com)",
			},
		]);

		// Schemeless-authority http(s) links degrade to plain text without emitting link tokens
		expect(
			tokenizeInlineMarkdown("[label](https:/api/tasks) [label](https:../foo) [label](https:\\\\evil.example.com)"),
		).toEqual([
			{ kind: "text", text: "[label](https:/api/tasks) [label](https:../foo) [label](https:\\\\evil.example.com)" },
		]);
	});
});
