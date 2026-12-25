import { useId, useState } from "react";

interface Props {
	title: string;
	count?: number;
	defaultOpen?: boolean;
	divider?: boolean;
	compact?: boolean;
	children: React.ReactNode;
}

export function CollapsibleSection({
	title,
	count,
	defaultOpen = true,
	divider = false,
	compact = false,
	children,
}: Props) {
	const [open, setOpen] = useState(defaultOpen);
	const [hasOpened, setHasOpened] = useState(defaultOpen);
	const contentId = useId();

	const handleToggle = () => {
		setOpen((prev) => !prev);
		setHasOpened(true);
	};

	return (
		<div>
			<h3 className="m-0">
				<button
					type="button"
					aria-expanded={open}
					aria-controls={contentId}
					onClick={handleToggle}
					className={`group flex min-h-[32px] w-full cursor-pointer items-center gap-2 rounded-md border-none bg-transparent px-1 text-left transition-colors hover:bg-surface/40 hover:text-text-primary pointer-coarse:min-h-11 ${
						divider ? "py-2" : "py-1"
					}`}
				>
					<svg
						aria-hidden="true"
						width={compact ? "11" : "12"}
						height={compact ? "11" : "12"}
						viewBox="0 0 12 12"
						fill="none"
						className={`shrink-0 text-text-quaternary transition-[transform,color] duration-200 group-hover:text-text-secondary ${open ? "rotate-90" : ""}`}
					>
						<path
							d="M4 2.5L8 6L4 9.5"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
					</svg>
					<span
						className={
							divider
								? "text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary transition-colors group-hover:text-text-primary"
								: compact
									? "text-[11.5px] font-medium text-text-tertiary transition-colors group-hover:text-text-primary"
									: "text-section-header transition-colors group-hover:text-text-primary"
						}
					>
						{title}
					</span>
					{count != null && count > 0 && <span className="text-meta tabular-nums text-text-quaternary">{count}</span>}
					{divider && <span aria-hidden="true" className="flex-1 border-b border-border/20" />}
				</button>
			</h3>

			<div
				id={contentId}
				className={`collapse-grid ${open ? "collapse-grid-open" : ""}`}
				inert={!open}
				aria-hidden={!open}
			>
				<div className="overflow-hidden">
					{hasOpened ? <div className={divider ? "pt-0.5" : "pt-1.5"}>{children}</div> : null}
				</div>
			</div>
		</div>
	);
}
