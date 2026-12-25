import { afterEach, describe, expect, it, vi } from "vitest";
import {
	getFocusableElements,
	hasOpenModalOrMenu,
	isComposingEvent,
	isRangeInputTarget,
	isSpaceInteractiveTarget,
	isTypingTarget,
	prefersReducedMotion,
} from "./dom";

class FakeElement {
	tagName: string;
	parent: FakeElement | null = null;
	hidden = false;
	offsetParent: FakeElement | null = null;
	private attrs = new Map<string, string>();

	constructor(tagName = "div") {
		this.tagName = tagName.toLowerCase();
	}

	setAttribute(name: string, value: string): void {
		this.attrs.set(name, value);
	}

	getAttribute(name: string): string | null {
		return this.attrs.get(name) ?? null;
	}

	hasAttribute(name: string): boolean {
		return this.attrs.has(name);
	}

	matchesSingle(selector: string): boolean {
		const trimmed = selector.trim();
		if (trimmed === "a[href]") return this.tagName === "a" && this.hasAttribute("href");
		if (trimmed === "[inert]") return this.hasAttribute("inert");
		const attrMatch = trimmed.match(/^\[([a-z0-9-]+)="([^"]+)"\]$/i);
		if (attrMatch) {
			return this.getAttribute(attrMatch[1]) === attrMatch[2];
		}
		return this.tagName === trimmed.toLowerCase();
	}

	closest(selectorList: string): FakeElement | null {
		const selectors = selectorList.split(",").map((s) => s.trim());
		let curr: FakeElement | null = this;
		while (curr) {
			if (selectors.some((sel) => curr?.matchesSingle(sel))) return curr;
			curr = curr.parent;
		}
		return null;
	}
}

class FakeHTMLElement extends FakeElement {
	isContentEditable = false;
}

class FakeHTMLInputElement extends FakeHTMLElement {
	constructor(public type: string) {
		super("input");
	}
}

class FakeHTMLTextAreaElement extends FakeHTMLElement {
	constructor() {
		super("textarea");
	}
}
class FakeHTMLSelectElement extends FakeHTMLElement {
	constructor() {
		super("select");
	}
}

describe("dom", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("returns false safely for null and non-element targets in non-DOM environments", () => {
		expect(isTypingTarget(null)).toBe(false);
		expect(isTypingTarget({} as EventTarget)).toBe(false);
	});

	it("distinguishes non-text inputs from text-entry controls", () => {
		vi.stubGlobal("HTMLElement", FakeHTMLElement);
		vi.stubGlobal("HTMLInputElement", FakeHTMLInputElement);
		vi.stubGlobal("HTMLTextAreaElement", FakeHTMLTextAreaElement);
		vi.stubGlobal("HTMLSelectElement", FakeHTMLSelectElement);

		for (const type of ["range", "checkbox", "radio", "button", "submit", "reset", "color", "file"]) {
			expect(isTypingTarget(new FakeHTMLInputElement(type) as unknown as EventTarget)).toBe(false);
		}

		for (const type of ["text", "search", "email", "password", ""]) {
			expect(isTypingTarget(new FakeHTMLInputElement(type) as unknown as EventTarget)).toBe(true);
		}

		expect(isTypingTarget(new FakeHTMLTextAreaElement() as unknown as EventTarget)).toBe(true);
		expect(isTypingTarget(new FakeHTMLSelectElement() as unknown as EventTarget)).toBe(true);

		const editable = new FakeHTMLElement();
		editable.isContentEditable = true;
		expect(isTypingTarget(editable as unknown as EventTarget)).toBe(true);

		const textbox = new FakeHTMLElement();
		textbox.setAttribute("role", "textbox");
		expect(isTypingTarget(textbox as unknown as EventTarget)).toBe(true);

		expect(isTypingTarget(new FakeHTMLElement() as unknown as EventTarget)).toBe(false);
	});

	it("evaluates prefersReducedMotion safely with and without window.matchMedia", () => {
		expect(prefersReducedMotion()).toBe(false);

		vi.stubGlobal("window", {});
		expect(prefersReducedMotion()).toBe(false);

		vi.stubGlobal("window", {
			matchMedia: (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }),
		});
		expect(prefersReducedMotion()).toBe(true);

		vi.stubGlobal("window", {
			matchMedia: () => ({ matches: false }),
		});
		expect(prefersReducedMotion()).toBe(false);
	});

	it("detects IME composition events via isComposing or keyCode 229", () => {
		expect(isComposingEvent({ isComposing: true })).toBe(true);
		expect(isComposingEvent({ keyCode: 229 })).toBe(true);
		expect(isComposingEvent({ isComposing: true, keyCode: 229 })).toBe(true);
		expect(isComposingEvent({ isComposing: false, keyCode: 13 })).toBe(false);
		expect(isComposingEvent({})).toBe(false);
	});

	it("detects Space-interactive targets and nested children safely", () => {
		expect(isSpaceInteractiveTarget(null)).toBe(false);
		expect(isSpaceInteractiveTarget({} as EventTarget)).toBe(false);

		vi.stubGlobal("Element", FakeElement);

		const button = new FakeHTMLElement("button");
		const iconInsideButton = new FakeHTMLElement("span");
		iconInsideButton.parent = button;
		expect(isSpaceInteractiveTarget(button as unknown as EventTarget)).toBe(true);
		expect(isSpaceInteractiveTarget(iconInsideButton as unknown as EventTarget)).toBe(true);

		const linkWithHref = new FakeHTMLElement("a");
		linkWithHref.setAttribute("href", "/tasks/openai-acquisition");
		expect(isSpaceInteractiveTarget(linkWithHref as unknown as EventTarget)).toBe(true);

		const linkWithoutHref = new FakeHTMLElement("a");
		expect(isSpaceInteractiveTarget(linkWithoutHref as unknown as EventTarget)).toBe(false);

		for (const tag of ["summary", "input", "select", "textarea"]) {
			expect(isSpaceInteractiveTarget(new FakeHTMLElement(tag) as unknown as EventTarget)).toBe(true);
		}

		for (const role of ["button", "menuitem", "tab", "checkbox", "switch", "radio"]) {
			const roleEl = new FakeHTMLElement("div");
			roleEl.setAttribute("role", role);
			expect(isSpaceInteractiveTarget(roleEl as unknown as EventTarget)).toBe(true);
		}

		expect(isSpaceInteractiveTarget(new FakeHTMLElement("div") as unknown as EventTarget)).toBe(false);
	});

	it("detects range inputs safely in Node and DOM environments", () => {
		expect(isRangeInputTarget(null)).toBe(false);
		expect(isRangeInputTarget({} as EventTarget)).toBe(false);

		vi.stubGlobal("HTMLInputElement", FakeHTMLInputElement);
		expect(isRangeInputTarget(new FakeHTMLInputElement("range") as unknown as EventTarget)).toBe(true);
		expect(isRangeInputTarget(new FakeHTMLInputElement("RANGE") as unknown as EventTarget)).toBe(true);
		expect(isRangeInputTarget(new FakeHTMLInputElement("text") as unknown as EventTarget)).toBe(false);
		expect(isRangeInputTarget(new FakeHTMLInputElement("checkbox") as unknown as EventTarget)).toBe(false);
		expect(isRangeInputTarget(new FakeHTMLElement("div") as unknown as EventTarget)).toBe(false);
	});

	it("checks open modals and menus safely via hasOpenModalOrMenu", () => {
		expect(hasOpenModalOrMenu()).toBe(false);

		const expectedSelector = 'dialog[open], [role="dialog"][aria-modal="true"], [role="menu"]';
		const querySelector = vi.fn().mockReturnValue(null);
		const fakeDoc = { querySelector } as unknown as Document;

		expect(hasOpenModalOrMenu(fakeDoc)).toBe(false);
		expect(querySelector).toHaveBeenCalledWith(expectedSelector);

		querySelector.mockReturnValueOnce({});
		expect(hasOpenModalOrMenu(fakeDoc)).toBe(true);

		vi.stubGlobal("document", { querySelector: vi.fn().mockReturnValue({}) });
		expect(hasOpenModalOrMenu()).toBe(true);
	});

	it("filters hidden, inert, and aria-hidden elements in getFocusableElements", () => {
		const container = new FakeHTMLElement("div");
		const visibleBtn = new FakeHTMLElement("button");
		visibleBtn.offsetParent = container;

		const fixedBtn = new FakeHTMLElement("button");
		fixedBtn.offsetParent = null;

		const hiddenPropBtn = new FakeHTMLElement("button");
		hiddenPropBtn.hidden = true;
		hiddenPropBtn.offsetParent = container;

		const inertWrap = new FakeHTMLElement("div");
		inertWrap.setAttribute("inert", "");
		const inertBtn = new FakeHTMLElement("button");
		inertBtn.parent = inertWrap;
		inertBtn.offsetParent = container;

		const ariaHiddenWrap = new FakeHTMLElement("div");
		ariaHiddenWrap.setAttribute("aria-hidden", "true");
		const ariaHiddenBtn = new FakeHTMLElement("button");
		ariaHiddenBtn.parent = ariaHiddenWrap;
		ariaHiddenBtn.offsetParent = container;

		const displayNoneBtn = new FakeHTMLElement("button");
		displayNoneBtn.offsetParent = container;

		const visibilityHiddenBtn = new FakeHTMLElement("button");
		visibilityHiddenBtn.offsetParent = container;

		const hiddenAncestorBtn = new FakeHTMLElement("button");
		hiddenAncestorBtn.offsetParent = null;

		const styles = new Map<FakeHTMLElement, Partial<CSSStyleDeclaration>>([
			[visibleBtn, { display: "inline-flex", visibility: "visible", position: "static" }],
			[fixedBtn, { display: "block", visibility: "visible", position: "fixed" }],
			[displayNoneBtn, { display: "none", visibility: "visible", position: "static" }],
			[visibilityHiddenBtn, { display: "block", visibility: "hidden", position: "static" }],
			[hiddenAncestorBtn, { display: "block", visibility: "visible", position: "relative" }],
		]);

		vi.stubGlobal("window", {
			getComputedStyle: (el: FakeHTMLElement) =>
				styles.get(el) ?? { display: "block", visibility: "visible", position: "static" },
		});

		const candidates = [
			visibleBtn,
			fixedBtn,
			hiddenPropBtn,
			inertBtn,
			ariaHiddenBtn,
			displayNoneBtn,
			visibilityHiddenBtn,
			hiddenAncestorBtn,
		];
		const querySelectorAll = vi.fn().mockReturnValue(candidates);
		const root = { querySelectorAll } as unknown as HTMLElement;

		const result = getFocusableElements(root);
		expect(querySelectorAll).toHaveBeenCalledWith(
			'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
		);
		expect(result).toEqual([visibleBtn, fixedBtn]);
	});

	it("handles null root, missing querySelectorAll, missing getComputedStyle, disabled, and tabindex=-1 safely", () => {
		expect(getFocusableElements(null as unknown as HTMLElement)).toEqual([]);
		expect(getFocusableElements({} as unknown as HTMLElement)).toEqual([]);

		// Without window.getComputedStyle or global getComputedStyle, falls back to offsetParent !== null
		vi.stubGlobal("window", {});
		vi.stubGlobal("getComputedStyle", undefined);

		const container = new FakeHTMLElement("div");
		const visibleBtn = new FakeHTMLElement("button");
		visibleBtn.offsetParent = container;

		const detachedBtn = new FakeHTMLElement("button");
		detachedBtn.offsetParent = null;

		const disabledBtn = new FakeHTMLElement("button");
		disabledBtn.setAttribute("disabled", "");
		disabledBtn.offsetParent = container;

		const negativeTabindexDiv = new FakeHTMLElement("div");
		negativeTabindexDiv.setAttribute("tabindex", "-1");
		negativeTabindexDiv.offsetParent = container;

		const positiveTabindexDiv = new FakeHTMLElement("div");
		positiveTabindexDiv.setAttribute("tabindex", "0");
		positiveTabindexDiv.offsetParent = container;

		// Simulate real DOM selector filtering for :not([disabled]) and :not([tabindex="-1"])
		const allElements = [visibleBtn, detachedBtn, disabledBtn, negativeTabindexDiv, positiveTabindexDiv];
		const querySelectorAll = vi.fn((selector: string) => {
			expect(selector).toContain("button:not([disabled])");
			expect(selector).toContain('[tabindex]:not([tabindex="-1"])');
			return allElements.filter(
				(el) =>
					(el.tagName === "button" && !el.hasAttribute("disabled")) ||
					(el.hasAttribute("tabindex") && el.getAttribute("tabindex") !== "-1"),
			);
		});
		const root = { querySelectorAll } as unknown as HTMLElement;

		expect(getFocusableElements(root)).toEqual([visibleBtn, positiveTabindexDiv]);
	});
});
