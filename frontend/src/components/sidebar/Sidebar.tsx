import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { IS_DEMO_MODE } from "../../lib/config";
import type { DemoRunIndexEntry } from "../../lib/demo-source";
import type { TaskSummary } from "../../lib/types";
import { ChevronLeftIcon, CloseIcon } from "../common/Icons";
import { TaskItem } from "../task/TaskItem";

interface Props {
	tasks: TaskSummary[];
	demoEntries?: DemoRunIndexEntry[];
	selectedTaskId: string | null;
	collapsed: boolean;
	mobileOpen: boolean;
	desktopInert?: boolean;
	onToggle: () => void;
	onCloseMobile: () => void;
	onSelectTask: (taskId: string) => void;
	onGoHome: () => void;
}

export const Sidebar = memo(function Sidebar({
	tasks,
	demoEntries = [],
	selectedTaskId,
	collapsed,
	mobileOpen,
	desktopInert = false,
	onToggle,
	onCloseMobile,
	onSelectTask,
	onGoHome,
}: Props) {
	const demoMap = useMemo(() => new Map(demoEntries.map((e) => [e.id, e])), [demoEntries]);
	const demoOrder = useMemo(() => new Map(demoEntries.map((e, i) => [e.id, i])), [demoEntries]);
	const mobileDrawerRef = useRef<HTMLDivElement>(null);
	const collapseBtnRef = useRef<HTMLButtonElement>(null);
	const expandBtnRef = useRef<HTMLButtonElement>(null);
	const restoreToggleFocusRef = useRef(false);
	const onCloseMobileRef = useRef(onCloseMobile);
	onCloseMobileRef.current = onCloseMobile;

	const sorted = useMemo(
		() =>
			[...tasks].sort((a, b) => {
				if (IS_DEMO_MODE && demoOrder.size > 0) {
					const idxA = demoOrder.get(a.taskId) ?? Number.MAX_SAFE_INTEGER;
					const idxB = demoOrder.get(b.taskId) ?? Number.MAX_SAFE_INTEGER;
					if (idxA !== idxB) return idxA - idxB;
				}
				const isActiveA = a.status === "running" || a.status === "queued";
				const isActiveB = b.status === "running" || b.status === "queued";
				if (isActiveA && !isActiveB) return -1;
				if (isActiveB && !isActiveA) return 1;
				return Date.parse(b.startedAt) - Date.parse(a.startedAt);
			}),
		[tasks, demoOrder],
	);

	// Auto-close mobile drawer if viewport resizes into desktop (lg >= 1024px)
	useEffect(() => {
		if (!mobileOpen || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const mql = window.matchMedia("(min-width: 1024px)");
		if (mql.matches) {
			onCloseMobileRef.current();
			return;
		}
		const handleChange = (e: MediaQueryListEvent) => {
			if (e.matches) onCloseMobileRef.current();
		};
		mql.addEventListener("change", handleChange);
		return () => mql.removeEventListener("change", handleChange);
	}, [mobileOpen]);

	useFocusTrap(mobileDrawerRef, {
		open: mobileOpen,
		onEscape: onCloseMobile,
	});

	useEffect(() => {
		if (!restoreToggleFocusRef.current) return;
		restoreToggleFocusRef.current = false;
		(collapsed ? expandBtnRef.current : collapseBtnRef.current)?.focus();
	}, [collapsed]);

	const activeCount = tasks.filter((t) => t.status === "running" || t.status === "queued").length;
	const homeLabel = IS_DEMO_MODE ? "Demo Gallery" : "New analysis";
	const isHomeActive = !selectedTaskId;

	const handleDesktopToggle = useCallback(() => {
		restoreToggleFocusRef.current = true;
		onToggle();
	}, [onToggle]);

	const handleSelect = useCallback(
		(taskId: string) => {
			onSelectTask(taskId);
			onCloseMobile();
		},
		[onSelectTask, onCloseMobile],
	);

	const handleHome = useCallback(() => {
		onGoHome();
		onCloseMobile();
	}, [onGoHome, onCloseMobile]);

	const renderExpandedContent = (isMobile: boolean) => (
		<div className="surface-panel flex h-full w-[228px] flex-col border-r border-border xl:w-60">
			{/* Header */}
			<div className="flex shrink-0 items-center gap-2 p-2.5">
				<button
					type="button"
					onClick={handleHome}
					aria-current={isHomeActive ? "page" : undefined}
					className={`flex flex-1 min-h-[34px] pointer-coarse:min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[12.5px] font-medium transition-colors ${
						isHomeActive
							? "border-accent/40 bg-surface text-text-primary"
							: "border-border bg-surface/55 text-text-secondary hover:border-border-light hover:bg-surface hover:text-text-primary"
					}`}
				>
					{IS_DEMO_MODE ? (
						<svg
							aria-hidden="true"
							className="shrink-0"
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
						>
							<rect x="3" y="3" width="7" height="7" rx="1" />
							<rect x="14" y="3" width="7" height="7" rx="1" />
							<rect x="3" y="14" width="7" height="7" rx="1" />
							<rect x="14" y="14" width="7" height="7" rx="1" />
						</svg>
					) : (
						<svg
							aria-hidden="true"
							className="shrink-0"
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
						>
							<line x1="12" y1="5" x2="12" y2="19" />
							<line x1="5" y1="12" x2="19" y2="12" />
						</svg>
					)}
					{homeLabel}
					{activeCount > 0 && (
						<span className="ml-auto flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums text-accent">
							<span className="status-dot-sm status-dot-pulse text-accent" />
							{activeCount}
						</span>
					)}
				</button>
				<button
					ref={isMobile ? undefined : collapseBtnRef}
					type="button"
					onClick={isMobile ? onCloseMobile : handleDesktopToggle}
					className="flex h-8 w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface hover:text-text-primary"
					title={isMobile ? "Close menu" : "Collapse sidebar"}
					aria-label={isMobile ? "Close menu" : "Collapse sidebar"}
				>
					{isMobile ? <CloseIcon /> : <ChevronLeftIcon className="h-4 w-4" />}
				</button>
			</div>

			{/* Task list */}
			<nav aria-label="Analyses" className="scrollbar-thin overscroll-contain flex-1 overflow-y-auto px-2 pb-2">
				{IS_DEMO_MODE && (
					<div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-text-quaternary">
						Recorded Analyses
					</div>
				)}
				{tasks.length === 0 ? (
					<p className="px-3 py-8 text-center text-[12px] text-text-quaternary">No analyses yet</p>
				) : (
					<ul className="m-0 list-none p-0">
						{sorted.map((t) => (
							<li key={t.taskId}>
								<TaskItem
									task={t}
									demoEntry={demoMap.get(t.taskId)}
									isSelected={t.taskId === selectedTaskId}
									onSelect={handleSelect}
								/>
							</li>
						))}
					</ul>
				)}
			</nav>

			{/* Quiet demo footer indicator */}
			{IS_DEMO_MODE && (
				<div className="shrink-0 border-t border-border px-3 py-2">
					<div className="flex items-center gap-2 text-[11px] text-text-tertiary">
						<span className="status-dot shrink-0 text-accent" />
						<span className="truncate">Static Demo · Offline data</span>
					</div>
				</div>
			)}
		</div>
	);

	return (
		<>
			{/* Desktop sidebar (>= lg) */}
			<aside aria-label="Analyses sidebar" inert={desktopInert || mobileOpen} className="hidden shrink-0 lg:flex">
				{collapsed ? (
					<div className="surface-panel flex w-12 flex-col items-center gap-2 border-r border-border py-2.5">
						<button
							ref={expandBtnRef}
							type="button"
							onClick={handleDesktopToggle}
							className="flex h-8 w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface hover:text-text-primary"
							title="Expand sidebar"
							aria-label="Expand sidebar"
						>
							<svg
								aria-hidden="true"
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
							>
								<polyline points="9 18 15 12 9 6" />
							</svg>
						</button>
						<button
							type="button"
							onClick={onGoHome}
							aria-current={isHomeActive ? "page" : undefined}
							className={`flex h-8 w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md transition-colors ${
								isHomeActive
									? "bg-surface text-text-primary ring-1 ring-inset ring-accent/35"
									: "text-text-tertiary hover:bg-surface hover:text-text-primary"
							}`}
							title={homeLabel}
							aria-label={homeLabel}
						>
							{IS_DEMO_MODE ? (
								<svg
									aria-hidden="true"
									width="14"
									height="14"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
								>
									<rect x="3" y="3" width="7" height="7" rx="1" />
									<rect x="14" y="3" width="7" height="7" rx="1" />
									<rect x="3" y="14" width="7" height="7" rx="1" />
									<rect x="14" y="14" width="7" height="7" rx="1" />
								</svg>
							) : (
								<svg
									aria-hidden="true"
									width="14"
									height="14"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
								>
									<line x1="12" y1="5" x2="12" y2="19" />
									<line x1="5" y1="12" x2="19" y2="12" />
								</svg>
							)}
						</button>
						{activeCount > 0 && (
							<span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent/20 font-mono text-[10px] tabular-nums text-accent">
								{activeCount}
							</span>
						)}
					</div>
				) : (
					renderExpandedContent(false)
				)}
			</aside>

			{/* Mobile / Tablet overlay drawer (< lg) */}
			{mobileOpen && (
				<div
					role="dialog"
					aria-modal="true"
					aria-label="Navigation menu"
					className="fixed inset-0 z-[60] flex lg:hidden"
				>
					<button
						type="button"
						tabIndex={-1}
						aria-hidden="true"
						onClick={onCloseMobile}
						className="fixed inset-0 animate-backdrop-enter border-none bg-backdrop backdrop-blur-xs"
					/>
					<div ref={mobileDrawerRef} className="relative z-10 h-full animate-slide-in-left">
						{renderExpandedContent(true)}
					</div>
				</div>
			)}
		</>
	);
});
