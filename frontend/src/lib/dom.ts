const NON_TEXT_INPUT_TYPES = new Set(["range", "checkbox", "radio", "button", "submit", "reset", "color", "file"]);
const SPACE_INTERACTIVE_SELECTOR =
	'button, a[href], summary, input, select, textarea, [role="button"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="switch"], [role="radio"]';
const OPEN_MODAL_OR_MENU_SELECTOR = 'dialog[open], [role="dialog"][aria-modal="true"], [role="menu"]';
const FOCUSABLE_SELECTOR =
	'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function prefersReducedMotion(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

export function isTypingTarget(target: EventTarget | null): boolean {
	if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
	if (typeof HTMLInputElement !== "undefined" && target instanceof HTMLInputElement) {
		return !NON_TEXT_INPUT_TYPES.has((target.type || "text").toLowerCase());
	}
	return (
		(typeof HTMLTextAreaElement !== "undefined" && target instanceof HTMLTextAreaElement) ||
		(typeof HTMLSelectElement !== "undefined" && target instanceof HTMLSelectElement) ||
		target.isContentEditable ||
		target.getAttribute("role") === "textbox"
	);
}

export function isComposingEvent(e: { isComposing?: boolean; keyCode?: number }): boolean {
	return Boolean(e.isComposing) || e.keyCode === 229;
}

export function isSpaceInteractiveTarget(target: EventTarget | null): boolean {
	if (typeof Element === "undefined" || !(target instanceof Element)) return false;
	return typeof target.closest === "function" && target.closest(SPACE_INTERACTIVE_SELECTOR) !== null;
}

export function isRangeInputTarget(target: EventTarget | null): boolean {
	if (typeof HTMLInputElement === "undefined" || !(target instanceof HTMLInputElement)) return false;
	return (target.type || "").toLowerCase() === "range";
}

export function hasOpenModalOrMenu(doc?: Document): boolean {
	const root = doc ?? (typeof document !== "undefined" ? document : undefined);
	if (!root || typeof root.querySelector !== "function") return false;
	return root.querySelector(OPEN_MODAL_OR_MENU_SELECTOR) !== null;
}

function getElementStyle(el: HTMLElement): CSSStyleDeclaration | null {
	if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
		return window.getComputedStyle(el);
	}
	if (typeof getComputedStyle === "function") {
		return getComputedStyle(el);
	}
	return null;
}

export function getFocusableElements(root: HTMLElement): HTMLElement[] {
	if (!root || typeof root.querySelectorAll !== "function") return [];
	const candidates = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
	return candidates.filter((el) => {
		if (el.hidden) return false;
		if (typeof el.closest === "function" && el.closest('[inert], [aria-hidden="true"]')) {
			return false;
		}
		const style = getElementStyle(el);
		if (style) {
			if (style.display === "none" || style.visibility === "hidden") return false;
			if (el.offsetParent === null && style.position !== "fixed") return false;
		} else if (el.offsetParent === null) {
			return false;
		}
		return true;
	});
}
