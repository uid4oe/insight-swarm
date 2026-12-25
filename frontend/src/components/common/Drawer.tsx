import {
	type AnimationEvent,
	type CSSProperties,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { getFocusableElements, isComposingEvent, prefersReducedMotion } from "../../lib/dom";
import { DrawerLayerContext } from "./DrawerLayerContext";
import { CloseIcon } from "./Icons";

const drawerStack: symbol[] = [];
const drawerStackListeners = new Set<() => void>();

function notifyDrawerStack(): void {
	for (const listener of drawerStackListeners) listener();
}

function useDrawerStackTopmost(): boolean {
	const idRef = useRef<symbol | null>(null);
	if (idRef.current === null) {
		idRef.current = Symbol("drawer");
	}
	const [isTop, setIsTop] = useState(true);

	useEffect(() => {
		const id = idRef.current;
		if (!id) return;
		drawerStack.push(id);
		const sync = () => {
			setIsTop(drawerStack[drawerStack.length - 1] === id);
		};
		drawerStackListeners.add(sync);
		notifyDrawerStack();
		return () => {
			drawerStackListeners.delete(sync);
			const idx = drawerStack.indexOf(id);
			if (idx >= 0) drawerStack.splice(idx, 1);
			notifyDrawerStack();
		};
	}, []);

	return isTop;
}

interface DrawerProps {
	onClose: () => void;
	onEscape?: () => void;
	width?: string;
	children: ReactNode;
	hero?: ReactNode;
	headerStart?: ReactNode;
	accent?: string;
	label?: string;
	hideBackdrop?: boolean;
	isTopmost?: boolean;
	restoreFocus?: boolean;
	scrollKey?: string;
}

export function Drawer({
	onClose,
	onEscape,
	width = "580px",
	children,
	hero,
	headerStart,
	accent,
	label = "Detail panel",
	hideBackdrop,
	isTopmost,
	restoreFocus,
	scrollKey,
}: DrawerProps) {
	const layerCtx = useContext(DrawerLayerContext);
	const stackIsTopmost = useDrawerStackTopmost();
	const effectiveIsTopmost =
		isTopmost ?? (layerCtx.isTopmost === undefined ? stackIsTopmost : layerCtx.isTopmost && stackIsTopmost);
	const effectiveHideBackdrop = hideBackdrop ?? layerCtx.hideBackdrop ?? false;
	const effectiveRestoreFocus = restoreFocus ?? layerCtx.restoreFocus ?? true;

	const [exiting, setExiting] = useState(false);
	const [scrolled, setScrolled] = useState(false);
	const contentRef = useRef<HTMLElement>(null);
	const headerStartRef = useRef<HTMLDivElement>(null);
	const closeBtnRef = useRef<HTMLButtonElement>(null);
	const prevScrollKeyRef = useRef(scrollKey);
	const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const closedRef = useRef(false);
	const exitingRef = useRef(false);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const onEscapeRef = useRef(onEscape);
	onEscapeRef.current = onEscape;

	const finalizeClose = useCallback(() => {
		if (closedRef.current) return;
		closedRef.current = true;
		if (exitTimerRef.current) {
			clearTimeout(exitTimerRef.current);
			exitTimerRef.current = null;
		}
		onCloseRef.current();
	}, []);

	const handleClose = useCallback(() => {
		if (closedRef.current || exitingRef.current) return;
		if (prefersReducedMotion()) {
			finalizeClose();
			return;
		}
		exitingRef.current = true;
		setExiting(true);
		// Fallback guard in case animationEnd does not fire
		exitTimerRef.current = setTimeout(finalizeClose, 260);
	}, [finalizeClose]);

	const handleCloseRef = useRef(handleClose);
	handleCloseRef.current = handleClose;

	const handleAnimationEnd = useCallback(
		(e: AnimationEvent<HTMLElement>) => {
			if (e.target !== e.currentTarget) return;
			if (exitingRef.current) finalizeClose();
		},
		[finalizeClose],
	);

	useEffect(() => {
		return () => {
			if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
		};
	}, []);

	useEffect(() => {
		if (scrollKey === undefined) return;
		const didChange = prevScrollKeyRef.current !== scrollKey;
		prevScrollKeyRef.current = scrollKey;
		if (contentRef.current) {
			contentRef.current.scrollTop = 0;
		}
		setScrolled(false);
		if (!didChange || !effectiveIsTopmost) return;
		const active = document.activeElement;
		const focusLost =
			!active || active === document.body || !active.isConnected || !contentRef.current?.contains(active);
		if (focusLost) {
			const backBtn = headerStartRef.current ? getFocusableElements(headerStartRef.current)[0] : undefined;
			(backBtn ?? closeBtnRef.current)?.focus();
		}
	}, [scrollKey, effectiveIsTopmost]);

	useEffect(() => {
		const el = contentRef.current;
		if (!el) return;
		const onScroll = () => setScrolled(el.scrollTop > 8);
		el.addEventListener("scroll", onScroll, { passive: true });
		return () => el.removeEventListener("scroll", onScroll);
	}, []);

	const handleEscapeKey = useCallback(() => {
		if (exitingRef.current || closedRef.current) return;
		if (onEscapeRef.current) onEscapeRef.current();
		else handleCloseRef.current();
	}, []);

	useFocusTrap(contentRef, {
		open: true,
		active: effectiveIsTopmost,
		onEscape: handleEscapeKey,
		restoreFocus: effectiveRestoreFocus,
	});

	const glowColor = accent ?? "var(--color-accent)";
	const dialogBackdropClass = effectiveHideBackdrop
		? "fixed inset-0 z-50 flex cursor-pointer justify-end bg-transparent"
		: `backdrop-overlay ${exiting ? "animate-backdrop-exit" : "animate-backdrop-enter"}`;

	const dialogNode = (
		<dialog
			open
			aria-modal="true"
			aria-label={label}
			inert={!effectiveIsTopmost}
			className={`${dialogBackdropClass} m-0 h-full max-h-full w-full max-w-full border-none p-0 font-sans text-[14px] text-text-secondary antialiased`}
			onClick={(e) => {
				if (e.target === e.currentTarget) handleClose();
			}}
			onKeyDown={(e) => {
				if (isComposingEvent(e.nativeEvent)) return;
				if (e.key === "Escape" && effectiveIsTopmost) {
					e.stopPropagation();
					if (exitingRef.current || closedRef.current) return;
					if (onEscapeRef.current) onEscapeRef.current();
					else handleClose();
				}
			}}
		>
			<section
				ref={contentRef}
				className={`scrollbar-thin overscroll-contain relative ml-auto flex h-dvh w-full max-w-full cursor-default flex-col overflow-y-auto rounded-none border-l-0 border-border/50 bg-drawer/[0.97] shadow-popup sm:w-[var(--drawer-width)] sm:max-w-[94vw] sm:rounded-l-2xl sm:border-l ${
					exiting ? "animate-drawer-exit" : "animate-drawer-enter"
				}`}
				style={{ "--drawer-width": width } as CSSProperties}
				onAnimationEnd={handleAnimationEnd}
			>
				{/* Ambient glow */}
				<div
					className="pointer-events-none absolute inset-x-0 top-0 h-48 opacity-[0.08]"
					style={{
						background: `radial-gradient(ellipse 80% 100% at 50% -30%, ${glowColor}, transparent)`,
					}}
				/>

				{/* Sticky top bar */}
				<div
					className={`sticky top-0 z-20 flex items-center justify-between gap-3 px-5 py-3 transition-colors duration-150 ${
						scrolled ? "border-b border-border/50 bg-drawer" : "border-b border-transparent"
					}`}
				>
					<div ref={headerStartRef} className="flex min-w-0 items-center">
						{headerStart}
					</div>
					<button
						ref={closeBtnRef}
						type="button"
						className={`flex h-8 w-8 min-h-[32px] min-w-[32px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border border-control-border transition-colors duration-150 ${
							scrolled
								? "bg-surface-elevated/95 text-text-primary hover:bg-surface-hover"
								: "bg-surface/80 text-text-secondary hover:bg-surface-hover hover:text-text-primary"
						}`}
						onClick={handleClose}
						aria-label="Close drawer"
					>
						<CloseIcon />
					</button>
				</div>

				{/* Hero header (optional) */}
				{hero && <div className="relative z-[1] shrink-0">{hero}</div>}

				{/* Scrollable content */}
				<div className="relative z-[1] flex-1 px-6 pb-12 pt-2">{children}</div>
			</section>
		</dialog>
	);

	// Portal to document.body so drawers triggered inside <main> stay outside `<main inert>`.
	return typeof document !== "undefined" ? createPortal(dialogNode, document.body) : dialogNode;
}
