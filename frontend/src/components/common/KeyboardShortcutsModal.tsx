import { useId, useRef } from "react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { IS_DEMO_MODE } from "../../lib/config";
import { isComposingEvent } from "../../lib/dom";
import { CloseIcon } from "./Icons";

interface Props {
	onClose: () => void;
	restoreFocus?: boolean;
}

const SHORTCUTS = [
	{ keys: ["+", "="], description: "Zoom in on knowledge graph" },
	{ keys: ["-"], description: "Zoom out on knowledge graph" },
	{ keys: ["0"], description: "Reset graph camera view" },
	{ keys: ["/"], description: "Focus graph node search" },
	{ keys: ["Enter", "Shift+Enter"], description: "Cycle matching graph nodes in search" },
	{ keys: ["l"], description: "Toggle connected-only findings" },
	...(IS_DEMO_MODE
		? [
				{ keys: ["r"], description: "Toggle replay mode" },
				{ keys: ["Space"], description: "Play / pause live event replay" },
				{ keys: ["\u2190", "\u2192"], description: "Step backward / forward in replay" },
			]
		: []),
	{ keys: ["n"], description: IS_DEMO_MODE ? "Open Demo Gallery" : "Start a new analysis" },
	{ keys: ["Esc"], description: "Close panel or clear graph selection" },
	{ keys: ["?"], description: "Toggle this keyboard shortcuts legend" },
] as const;

export function KeyboardShortcutsModal({ onClose, restoreFocus = true }: Props) {
	const titleId = useId();
	const panelRef = useRef<HTMLDivElement>(null);
	const closeBtnRef = useRef<HTMLButtonElement>(null);

	useFocusTrap(panelRef, {
		initialFocusRef: closeBtnRef,
		onEscape: onClose,
		restoreFocus,
	});

	return (
		<dialog
			open
			aria-modal="true"
			aria-labelledby={titleId}
			className="fixed inset-0 z-[70] m-0 flex h-full max-h-full w-full max-w-full animate-backdrop-enter items-center justify-center border-none bg-black/60 p-4 backdrop-blur-xs"
			onClick={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
			onKeyDown={(e) => {
				if (isComposingEvent(e.nativeEvent)) return;
				if (e.key === "Escape") {
					e.stopPropagation();
					onClose();
				}
			}}
		>
			<div
				ref={panelRef}
				className="scrollbar-thin overscroll-contain max-h-[85dvh] w-full max-w-md animate-fade-in overflow-y-auto rounded-xl border border-border-light bg-panel p-5 shadow-popup"
			>
				<div className="mb-4 flex items-center justify-between">
					<div>
						<h2 id={titleId} className="text-[15px] font-semibold text-text-primary">
							Keyboard Shortcuts
						</h2>
						<p className="text-[12px] text-text-tertiary">
							{IS_DEMO_MODE ? "Quick navigation across graph & replay" : "Quick navigation across the knowledge graph"}
						</p>
					</div>
					<button
						ref={closeBtnRef}
						type="button"
						onClick={onClose}
						aria-label="Close shortcuts"
						className="flex h-8 w-8 min-h-[32px] min-w-[32px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-full border border-control-border text-text-tertiary transition-colors hover:bg-surface hover:text-text-primary"
					>
						<CloseIcon />
					</button>
				</div>

				<div className="divide-y divide-border/40">
					{SHORTCUTS.map((item) => (
						<div key={item.description} className="flex items-center justify-between gap-4 py-2 text-[12.5px]">
							<span className="text-text-secondary">{item.description}</span>
							<div className="flex shrink-0 items-center gap-1">
								{item.keys.map((k) => (
									<kbd
										key={k}
										className="inline-flex min-w-[24px] items-center justify-center rounded border border-border-light bg-surface px-1.5 py-0.5 font-mono text-[11px] font-medium text-text-primary"
									>
										{k}
									</kbd>
								))}
							</div>
						</div>
					))}
				</div>
			</div>
		</dialog>
	);
}
