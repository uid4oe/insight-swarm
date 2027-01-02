import { useContext, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { isComposingEvent } from "../../lib/dom";
import { DrawerLayerContext } from "./DrawerLayerContext";
import { CloseIcon } from "./Icons";

interface Props {
	title: string;
	error: Error;
	onRetry: () => void;
	onClose: () => void;
	isTopmost?: boolean;
	restoreFocus?: boolean;
}

export function DrawerErrorFallback({ title, error, onRetry, onClose, isTopmost, restoreFocus }: Props) {
	const titleId = useId();
	const panelRef = useRef<HTMLDivElement>(null);
	const closeBtnRef = useRef<HTMLButtonElement>(null);
	const layerCtx = useContext(DrawerLayerContext);
	const effectiveIsTopmost = isTopmost ?? layerCtx.isTopmost ?? true;
	const effectiveRestoreFocus = restoreFocus ?? layerCtx.restoreFocus ?? true;

	useFocusTrap(panelRef, {
		open: true,
		active: effectiveIsTopmost,
		initialFocusRef: closeBtnRef,
		onEscape: onClose,
		restoreFocus: effectiveRestoreFocus,
	});

	const dialogNode = (
		<dialog
			open
			aria-modal="true"
			aria-labelledby={titleId}
			inert={!effectiveIsTopmost}
			className="backdrop-overlay m-0 h-full max-h-full w-full max-w-full border-none p-0 font-sans text-[14px] text-text-secondary antialiased"
			onClick={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
			onKeyDown={(e) => {
				if (isComposingEvent(e.nativeEvent)) return;
				if (e.key === "Escape" && effectiveIsTopmost) {
					e.stopPropagation();
					onClose();
				}
			}}
		>
			<div
				ref={panelRef}
				className="relative ml-auto flex h-dvh w-full max-w-full cursor-default flex-col items-center justify-center border-l border-border/50 bg-drawer/[0.97] p-8 text-center shadow-popup sm:w-[460px] sm:max-w-[94vw] sm:rounded-l-2xl"
			>
				<button
					ref={closeBtnRef}
					type="button"
					onClick={onClose}
					aria-label="Close panel"
					className="absolute top-4 right-4 flex h-8 w-8 min-h-[32px] min-w-[32px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-full border border-control-border bg-surface/80 text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
				>
					<CloseIcon />
				</button>
				<div className="icon-circle-error mb-4">
					<span className="text-lg text-error" aria-hidden="true">
						!
					</span>
				</div>
				<h2 id={titleId} className="mb-2 text-[15px] font-semibold text-error">
					{title}
				</h2>
				<p role="alert" className="mb-6 max-w-sm text-[13px] leading-relaxed text-text-tertiary">
					{error.message || "An unexpected error occurred while rendering this view."}
				</p>
				<div className="flex items-center gap-2.5">
					<button type="button" onClick={onRetry} className="btn-ghost px-4 py-2 text-[12.5px]">
						Try again
					</button>
					<button type="button" onClick={onClose} className="btn-primary px-4 py-2 text-[12.5px]">
						Close
					</button>
				</div>
			</div>
		</dialog>
	);

	// Portal to document.body so the fallback stays interactive while <main> is inert.
	return typeof document !== "undefined" ? createPortal(dialogNode, document.body) : dialogNode;
}
