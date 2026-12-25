import { type RefObject, useEffect, useRef } from "react";
import { getFocusableElements, isComposingEvent } from "../lib/dom";

export interface UseFocusTrapOptions {
	open?: boolean;
	active?: boolean;
	initialFocusRef?: RefObject<HTMLElement | null>;
	onEscape?: () => void;
	restoreFocus?: boolean;
}

export function useFocusTrap(containerRef: RefObject<HTMLElement | null>, options: UseFocusTrapOptions = {}): void {
	const { open = true, active = open, initialFocusRef, onEscape, restoreFocus = true } = options;
	const onEscapeRef = useRef(onEscape);
	onEscapeRef.current = onEscape;
	const restoreFocusRef = useRef(restoreFocus);
	restoreFocusRef.current = restoreFocus;

	const wasOpenRef = useRef(false);
	const previousFocusRef = useRef<HTMLElement | null>(null);

	// Capture focus before commit so applying `inert` to background regions in the same render cannot blur the trigger first.
	if (open && !wasOpenRef.current && typeof document !== "undefined") {
		const activeEl = document.activeElement;
		previousFocusRef.current = activeEl instanceof HTMLElement && activeEl !== document.body ? activeEl : null;
	}

	useEffect(() => {
		if (!open) {
			wasOpenRef.current = false;
			previousFocusRef.current = null;
			return;
		}
		wasOpenRef.current = true;
		const previousFocus =
			previousFocusRef.current ??
			(document.activeElement instanceof HTMLElement && document.activeElement !== document.body
				? document.activeElement
				: null);
		const container = containerRef.current;
		if (initialFocusRef?.current) {
			initialFocusRef.current.focus();
		} else if (container) {
			getFocusableElements(container)[0]?.focus();
		}
		return () => {
			wasOpenRef.current = false;
			if (restoreFocusRef.current && previousFocus?.isConnected) {
				previousFocus.focus();
			}
		};
	}, [open, containerRef, initialFocusRef]);

	useEffect(() => {
		if (!open || !active) return;
		const container = containerRef.current;
		if (!container) return;

		const handleKeyDown = (e: KeyboardEvent) => {
			if (isComposingEvent(e)) return;
			if (typeof container.closest === "function" && container.closest("[inert]")) return;
			if (typeof container.getClientRects === "function" && container.getClientRects().length === 0) return;
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopImmediatePropagation();
				e.stopPropagation();
				onEscapeRef.current?.();
				return;
			}
			if (e.key !== "Tab") return;
			const focusable = getFocusableElements(container);
			if (focusable.length === 0) {
				e.preventDefault();
				return;
			}
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (e.shiftKey) {
				if (document.activeElement === first || !container.contains(document.activeElement)) {
					e.preventDefault();
					last.focus();
				}
			} else if (document.activeElement === last || !container.contains(document.activeElement)) {
				e.preventDefault();
				first.focus();
			}
		};

		document.addEventListener("keydown", handleKeyDown, true);
		return () => {
			document.removeEventListener("keydown", handleKeyDown, true);
		};
	}, [open, active, containerRef]);
}
