import { afterEach, describe, expect, it, vi } from "vitest";
import { copyToClipboard, copyWithToast } from "./clipboard";
import { showToast } from "./toast";

vi.mock("./toast", () => ({
	showToast: vi.fn(),
}));

interface FakeTextarea {
	value: string;
	readOnly: boolean;
	tabIndex: number;
	style: Record<string, string>;
	parentNode: { removeChild: ReturnType<typeof vi.fn> } | null;
	attrs: Map<string, string>;
	setAttribute: ReturnType<typeof vi.fn>;
	focus: ReturnType<typeof vi.fn>;
	select: ReturnType<typeof vi.fn>;
	setSelectionRange: ReturnType<typeof vi.fn>;
	remove: ReturnType<typeof vi.fn>;
}

function setupFakeDocument(execResult: boolean | Error = true) {
	const created: FakeTextarea[] = [];
	const removeChild = vi.fn((node: FakeTextarea) => {
		node.parentNode = null;
	});
	const body = {
		appendChild: vi.fn((node: FakeTextarea) => {
			node.parentNode = body;
		}),
		removeChild,
	};
	const activeElement = { focus: vi.fn() };
	const clonedRange = { id: "cloned-range" };
	const range = { cloneRange: vi.fn(() => clonedRange) };
	const selection = {
		rangeCount: 1,
		getRangeAt: vi.fn(() => range),
		removeAllRanges: vi.fn(),
		addRange: vi.fn(),
	};
	const execCommand = vi.fn(() => {
		if (execResult instanceof Error) throw execResult;
		return execResult;
	});
	const createElement = vi.fn(() => {
		const attrs = new Map<string, string>();
		const el: FakeTextarea = {
			value: "",
			readOnly: false,
			tabIndex: 0,
			style: {},
			parentNode: null,
			attrs,
			setAttribute: vi.fn((k: string, v: string) => {
				attrs.set(k, v);
			}),
			focus: vi.fn(),
			select: vi.fn(),
			setSelectionRange: vi.fn(),
			remove: vi.fn(),
		};
		created.push(el);
		return el;
	});

	vi.stubGlobal("document", {
		body,
		activeElement,
		getSelection: vi.fn(() => selection),
		createElement,
		execCommand,
	});

	return { created, body, removeChild, activeElement, selection, clonedRange, execCommand, createElement };
}

describe("clipboard", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.clearAllMocks();
	});

	describe("copyToClipboard", () => {
		it("copies text and returns true when clipboard API succeeds", async () => {
			const writeText = vi.fn().mockResolvedValue(undefined);
			vi.stubGlobal("navigator", { clipboard: { writeText } });

			await expect(copyToClipboard("hello world")).resolves.toBe(true);
			expect(writeText).toHaveBeenCalledWith("hello world");
		});

		it("falls back to execCommand('copy') when native clipboard writeText rejects", async () => {
			const writeText = vi.fn().mockRejectedValue(new Error("permission denied"));
			vi.stubGlobal("navigator", { clipboard: { writeText } });
			const fakeDoc = setupFakeDocument(true);

			await expect(copyToClipboard("fallback text")).resolves.toBe(true);
			expect(writeText).toHaveBeenCalledWith("fallback text");
			expect(fakeDoc.createElement).toHaveBeenCalledWith("textarea");
			expect(fakeDoc.execCommand).toHaveBeenCalledWith("copy");

			const textarea = fakeDoc.created[0];
			expect(textarea.value).toBe("fallback text");
			expect(textarea.readOnly).toBe(true);
			expect(textarea.attrs.get("readonly")).toBe("");
			expect(textarea.style.left).toBe("-9999px");
			expect(textarea.select).toHaveBeenCalled();
			expect(textarea.setSelectionRange).toHaveBeenCalledWith(0, "fallback text".length);
			expect(fakeDoc.removeChild).toHaveBeenCalledWith(textarea);
			expect(textarea.parentNode).toBeNull();
			expect(fakeDoc.selection.removeAllRanges).toHaveBeenCalled();
			expect(fakeDoc.selection.addRange).toHaveBeenCalledWith(fakeDoc.clonedRange);
			expect(fakeDoc.activeElement.focus).toHaveBeenCalledWith({ preventScroll: true });
		});

		it("falls back to execCommand('copy') when navigator.clipboard is missing", async () => {
			vi.stubGlobal("navigator", {});
			const fakeDoc = setupFakeDocument(true);

			await expect(copyToClipboard("no native api")).resolves.toBe(true);
			expect(fakeDoc.execCommand).toHaveBeenCalledWith("copy");
			expect(fakeDoc.created[0].parentNode).toBeNull();
		});

		it("cleans up textarea and returns false when execCommand throws", async () => {
			vi.stubGlobal("navigator", {});
			const fakeDoc = setupFakeDocument(new Error("execCommand blocked"));

			await expect(copyToClipboard("boom")).resolves.toBe(false);
			expect(fakeDoc.removeChild).toHaveBeenCalledWith(fakeDoc.created[0]);
			expect(fakeDoc.activeElement.focus).toHaveBeenCalledWith({ preventScroll: true });
		});

		it("returns false when clipboard writeText rejects and no document fallback is available", async () => {
			const writeText = vi.fn().mockRejectedValue(new Error("permission denied"));
			vi.stubGlobal("navigator", { clipboard: { writeText } });

			await expect(copyToClipboard("secret")).resolves.toBe(false);
		});

		it("returns false when both navigator.clipboard and document.execCommand are unavailable", async () => {
			vi.stubGlobal("navigator", {});

			await expect(copyToClipboard("test")).resolves.toBe(false);
		});
	});

	describe("copyWithToast", () => {
		it("shows a success toast when copy succeeds", async () => {
			const writeText = vi.fn().mockResolvedValue(undefined);
			vi.stubGlobal("navigator", { clipboard: { writeText } });

			await expect(copyWithToast("https://example.com", "Link copied")).resolves.toBe(true);
			expect(writeText).toHaveBeenCalledWith("https://example.com");
			expect(showToast).toHaveBeenCalledWith("Link copied", "success");
		});

		it("shows a success toast when native clipboard is missing and execCommand succeeds", async () => {
			vi.stubGlobal("navigator", {});
			const fakeDoc = setupFakeDocument(true);

			await expect(copyWithToast("https://example.com", "Link copied")).resolves.toBe(true);
			expect(fakeDoc.execCommand).toHaveBeenCalledWith("copy");
			expect(showToast).toHaveBeenCalledWith("Link copied", "success");
		});

		it("shows custom error toast when copy rejects", async () => {
			const writeText = vi.fn().mockRejectedValue(new Error("denied"));
			vi.stubGlobal("navigator", { clipboard: { writeText } });

			await expect(copyWithToast("text", "Copied", "Copy failed")).resolves.toBe(false);
			expect(showToast).toHaveBeenCalledWith("Copy failed", "error");
		});

		it("uses default error toast message when none is provided", async () => {
			const writeText = vi.fn().mockRejectedValue(new Error("denied"));
			vi.stubGlobal("navigator", { clipboard: { writeText } });

			await expect(copyWithToast("text", "Copied")).resolves.toBe(false);
			expect(showToast).toHaveBeenCalledWith("Could not copy to clipboard", "error");
		});

		it("shows unavailable toast when both native and legacy clipboard APIs are missing", async () => {
			vi.stubGlobal("navigator", {});

			await expect(copyWithToast("text", "Copied")).resolves.toBe(false);
			expect(showToast).toHaveBeenCalledWith("Clipboard unavailable in this browser", "error");
		});
	});
});
