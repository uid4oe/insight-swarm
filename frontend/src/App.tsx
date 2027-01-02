import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { DrawerErrorFallback } from "./components/common/DrawerErrorFallback";
import { DrawerLayerProvider } from "./components/common/DrawerLayerContext";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { CloseIcon, MenuIcon } from "./components/common/Icons";
import { ThemeToggle } from "./components/common/ThemeToggle";
import { ToastContainer } from "./components/common/Toast";
import { HomePrompt } from "./components/home/HomePrompt";
import { Sidebar } from "./components/sidebar/Sidebar";
import { TaskView } from "./components/task/TaskView";
import { prefetchDemoAnalysis, prefetchReplayAssets } from "./components/task/TaskViewShared";
import { useTaskListSSE } from "./hooks/useTaskListSSE";
import { IS_DEMO_MODE } from "./lib/config";
import { FLAGSHIP_DEMO_ID } from "./lib/demo-source";
import { hasOpenModalOrMenu, isComposingEvent, isTypingTarget } from "./lib/dom";
import { buildThesisIndexMap } from "./lib/emergence-analytics";
import { parseRouteState } from "./lib/router";
import { type DrawerNavOptions, useAppStore } from "./lib/store";

const DEFAULT_DOCUMENT_TITLE = "Insight Swarm — Emergent Multi-Agent Intelligence";

const ThesisDetailView = lazy(() =>
	import("./components/detail/ThesisDetail").then((m) => ({ default: m.ThesisDetailView })),
);
const FindingDetail = lazy(() =>
	import("./components/detail/FindingDetail").then((m) => ({ default: m.FindingDetail })),
);
const KeyboardShortcutsModal = lazy(() =>
	import("./components/common/KeyboardShortcutsModal").then((m) => ({ default: m.KeyboardShortcutsModal })),
);

function useOverlayFocusRestore(isOpen: boolean, canRestore: boolean) {
	const triggerRef = useRef<HTMLElement | null>(null);
	const wasOpenRef = useRef(false);

	// Capture the originating non-modal trigger before commit sets `inert` on <main>/<aside>.
	if (isOpen && !wasOpenRef.current && typeof document !== "undefined") {
		const activeEl = document.activeElement;
		if (
			activeEl instanceof HTMLElement &&
			activeEl !== document.body &&
			!activeEl.closest('dialog, [role="dialog"][aria-modal="true"]')
		) {
			triggerRef.current = activeEl;
		}
	}

	useEffect(() => {
		if (isOpen) {
			wasOpenRef.current = true;
			return;
		}
		if (!wasOpenRef.current) return;
		wasOpenRef.current = false;
		const trigger = triggerRef.current;
		triggerRef.current = null;
		if (canRestore && trigger?.isConnected) {
			trigger.focus();
		}
	}, [isOpen, canRestore]);
}

export function App() {
	// Granular selectors — hovering a thesis (highlightedThesisId) never re-renders <App />
	const tasks = useAppStore((s) => s.tasks);
	const demoEntries = useAppStore((s) => s.demoEntries);
	const selectedTaskId = useAppStore((s) => s.selectedTaskId);
	const isInvalidTaskPath = useAppStore((s) => s.isInvalidTaskPath);
	const archivedState = useAppStore((s) => s.archivedState);
	const archivedError = useAppStore((s) => s.archivedError);
	const pendingGraphState = useAppStore((s) => (s.pendingThesisId || s.pendingFindingId ? s.activeGraphState : null));
	const replayMode = useAppStore((s) => s.replayMode);
	const thesisOverlay = useAppStore((s) => s.thesisOverlay);
	const findingOverlay = useAppStore((s) => s.findingOverlay);
	const drawerBackStack = useAppStore((s) => s.drawerBackStack);
	const activeAgentId = useAppStore((s) => s.activeAgentId);
	const pendingThesisId = useAppStore((s) => s.pendingThesisId);
	const pendingFindingId = useAppStore((s) => s.pendingFindingId);
	const error = useAppStore((s) => s.error);
	const creating = useAppStore((s) => s.creating);
	const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);

	const selectTask = useAppStore((s) => s.selectTask);
	const deselectTask = useAppStore((s) => s.deselectTask);
	const setReplayMode = useAppStore((s) => s.setReplayMode);
	const setError = useAppStore((s) => s.setError);
	const toggleSidebar = useAppStore((s) => s.toggleSidebar);
	const openThesis = useAppStore((s) => s.openThesis);
	const closeThesis = useAppStore((s) => s.closeThesis);
	const openFinding = useAppStore((s) => s.openFinding);
	const navigateToFinding = useAppStore((s) => s.navigateToFinding);
	const goBackDrawer = useAppStore((s) => s.goBackDrawer);
	const closeFinding = useAppStore((s) => s.closeFinding);
	const setActiveAgentId = useAppStore((s) => s.setActiveAgentId);
	const focusThesisOnGraph = useAppStore((s) => s.focusThesisOnGraph);
	const focusFindingOnGraph = useAppStore((s) => s.focusFindingOnGraph);
	const clearPendingDeepLinks = useAppStore((s) => s.clearPendingDeepLinks);
	const applyRouteState = useAppStore((s) => s.applyRouteState);
	const createTask = useAppStore((s) => s.createTask);
	const loadArchivedState = useAppStore((s) => s.loadArchivedState);

	const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const [archivedRetryKey, setArchivedRetryKey] = useState(0);
	const [taskViewErrorTaskId, setTaskViewErrorTaskId] = useState<string | null>(null);

	const selectedTask = tasks.find((t) => t.taskId === selectedTaskId) ?? null;
	const selectedTaskStatus = selectedTask?.status ?? null;
	const isRunning = selectedTaskStatus === "running" || selectedTaskStatus === "queued";
	const isTaskViewErrored = Boolean(selectedTask && taskViewErrorTaskId === selectedTask.taskId);

	const hasOpenDrawer = Boolean(
		thesisOverlay || findingOverlay || (selectedTask && !isTaskViewErrored && activeAgentId),
	);
	const hasAnyModalOpen = hasOpenDrawer || shortcutsOpen || mobileSidebarOpen;

	useEffect(() => {
		if (taskViewErrorTaskId && taskViewErrorTaskId !== selectedTask?.taskId) {
			setTaskViewErrorTaskId(null);
		}
	}, [taskViewErrorTaskId, selectedTask?.taskId]);

	useEffect(() => {
		if ((!selectedTask || isTaskViewErrored) && activeAgentId) {
			setActiveAgentId(null);
		}
	}, [selectedTask, isTaskViewErrored, activeAgentId, setActiveAgentId]);

	useOverlayFocusRestore(hasOpenDrawer, !shortcutsOpen && !mobileSidebarOpen);
	useOverlayFocusRestore(shortcutsOpen, !hasOpenDrawer && !mobileSidebarOpen);

	const { pollError, initialLoaded, loadFailed, retry } = useTaskListSSE();

	const isInitialLoadingView =
		!selectedTask && (selectedTaskId || (IS_DEMO_MODE && !isInvalidTaskPath)) && !initialLoaded;
	const isLoadFailedView = !selectedTask && !isInitialLoadingView && Boolean(selectedTaskId && loadFailed);
	const isNotFoundView =
		!selectedTask && !isInitialLoadingView && !isLoadFailedView && Boolean(selectedTaskId || isInvalidTaskPath);

	useEffect(() => {
		if (selectedTask) {
			const activeTitle = selectedTask.title.trim() || selectedTask.prompt.trim();
			document.title = activeTitle
				? replayMode
					? `${activeTitle} — Replay · Insight Swarm`
					: `${activeTitle} · Insight Swarm`
				: DEFAULT_DOCUMENT_TITLE;
			return;
		}
		if (isNotFoundView) {
			document.title = "Analysis not found · Insight Swarm";
			return;
		}
		document.title = DEFAULT_DOCUMENT_TITLE;
	}, [selectedTask, replayMode, isNotFoundView]);

	// Parallel cold-load prefetch in Demo Mode while index.json is in flight
	useEffect(() => {
		if (!IS_DEMO_MODE || isInvalidTaskPath || initialLoaded) return;
		const targetId = selectedTaskId ?? FLAGSHIP_DEMO_ID;
		if (selectedTaskId && replayMode) {
			prefetchReplayAssets(targetId);
		} else {
			prefetchDemoAnalysis(targetId);
		}
	}, [selectedTaskId, isInvalidTaskPath, initialLoaded, replayMode]);

	const backEntry = drawerBackStack[drawerBackStack.length - 1] ?? null;
	const canGoBack = drawerBackStack.length > 0;
	const backLabel = backEntry?.label;

	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (e.defaultPrevented || isComposingEvent(e)) return;

			if (e.key === "Escape") {
				const targetEl =
					e.target instanceof Element
						? e.target
						: document.activeElement instanceof Element
							? document.activeElement
							: null;
				if (
					targetEl?.closest('[role="menu"], [role="dialog"], [data-followup-chat="expanded"]') ||
					(targetEl?.closest("[data-followup-chat]") && isTypingTarget(targetEl))
				) {
					return;
				}
				if (mobileSidebarOpen) {
					setMobileSidebarOpen(false);
					return;
				}
				if (shortcutsOpen) {
					setShortcutsOpen(false);
					return;
				}
				if (findingOverlay) {
					if (drawerBackStack.length > 0) goBackDrawer();
					else closeFinding();
					return;
				}
				if (thesisOverlay) {
					if (drawerBackStack.length > 0) goBackDrawer();
					else closeThesis();
					return;
				}
				const state = useAppStore.getState();
				if (state.activeAgentId) {
					if (state.drawerBackStack.length > 0) state.goBackDrawer();
					else state.setActiveAgentId(null);
					return;
				}
				if (state.focusedNodeId) {
					state.setFocusedNodeId(null);
				} else if (state.selectedGraphThesisId) {
					state.setSelectedGraphThesis(null);
				}
				return;
			}

			if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target) || mobileSidebarOpen) return;

			const hasBlockingDialog = hasOpenModalOrMenu() || document.querySelector('[role="dialog"]') !== null;

			if (e.key === "?" || (e.shiftKey && e.key === "/")) {
				if (hasBlockingDialog && !shortcutsOpen) return;
				e.preventDefault();
				setShortcutsOpen((v) => !v);
				return;
			}

			if (hasBlockingDialog) return;

			if (
				IS_DEMO_MODE &&
				!e.shiftKey &&
				e.key.toLowerCase() === "r" &&
				selectedTaskId &&
				!thesisOverlay &&
				!findingOverlay &&
				!activeAgentId &&
				!shortcutsOpen
			) {
				e.preventDefault();
				setReplayMode(!replayMode);
				return;
			}

			if (
				!e.shiftKey &&
				e.key.toLowerCase() === "n" &&
				!creating &&
				!thesisOverlay &&
				!findingOverlay &&
				!activeAgentId &&
				!shortcutsOpen
			) {
				e.preventDefault();
				deselectTask();
			}
		};
		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, [
		creating,
		selectedTaskId,
		replayMode,
		thesisOverlay,
		findingOverlay,
		drawerBackStack,
		activeAgentId,
		mobileSidebarOpen,
		shortcutsOpen,
		closeFinding,
		closeThesis,
		goBackDrawer,
		setReplayMode,
		deselectTask,
	]);

	// Restore full deep-link route state on browser back/forward
	useEffect(() => {
		const handlePopState = () => {
			applyRouteState(parseRouteState());
		};
		window.addEventListener("popstate", handlePopState);
		return () => window.removeEventListener("popstate", handlePopState);
	}, [applyRouteState]);

	// Load archived state only for known non-running tasks (avoids fetching invalid slugs or pre-load running tasks)
	// biome-ignore lint/correctness/useExhaustiveDependencies: archivedRetryKey intentionally retriggers fetch on Retry
	useEffect(() => {
		if (!selectedTaskId || !selectedTaskStatus || isRunning) {
			useAppStore.getState().setArchivedState(null);
			return;
		}
		const controller = new AbortController();
		void loadArchivedState(selectedTaskId, controller.signal);
		return () => controller.abort();
	}, [selectedTaskId, selectedTaskStatus, isRunning, archivedRetryKey, loadArchivedState]);

	// Resolve deep-linked ?thesis= and ?finding= overlays once task state is loaded
	useEffect(() => {
		if (!selectedTaskId || (!pendingThesisId && !pendingFindingId)) return;
		const loadedArchived = archivedState?.taskId === selectedTaskId ? archivedState : null;
		const liveReplayGraph = useAppStore.getState().activeGraphState;
		const graph = replayMode ? liveReplayGraph : (loadedArchived ?? pendingGraphState);
		if (!graph) return;

		if (pendingThesisId) {
			const match = graph.theses.find((t) => t.id === pendingThesisId);
			if (match) {
				openThesis(selectedTaskId, match.id);
				return;
			}
			// In replay mode, clear absent deep links immediately so scrubbing forward never ambushes with a drawer
			if (replayMode || (loadedArchived && !loadedArchived.theses.some((t) => t.id === pendingThesisId))) {
				clearPendingDeepLinks({ thesis: true });
			}
		}

		if (pendingFindingId) {
			const target = graph.findings.find((f) => f.id === pendingFindingId);
			if (target) {
				openFinding(target, graph.findings, graph.connections);
				return;
			}
			if (replayMode || (loadedArchived && !loadedArchived.findings.some((f) => f.id === pendingFindingId))) {
				clearPendingDeepLinks({ finding: true });
			}
		}
	}, [
		selectedTaskId,
		replayMode,
		pendingThesisId,
		pendingFindingId,
		archivedState,
		pendingGraphState,
		openThesis,
		openFinding,
		clearPendingDeepLinks,
	]);

	const handleRetryArchived = useCallback(() => {
		if (selectedTaskId) {
			setArchivedRetryKey((n) => n + 1);
		}
	}, [selectedTaskId]);

	const handleCloseMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);
	const handleOpenMobileSidebar = useCallback(() => setMobileSidebarOpen(true), []);
	const handleOpenShortcuts = useCallback(() => setShortcutsOpen(true), []);
	const handleCloseShortcuts = useCallback(() => setShortcutsOpen(false), []);
	const handleTaskViewError = useCallback(() => {
		setTaskViewErrorTaskId(useAppStore.getState().selectedTaskId);
		if (useAppStore.getState().activeAgentId) {
			setActiveAgentId(null);
		}
	}, [setActiveAgentId]);
	const handleTaskViewReset = useCallback(() => setTaskViewErrorTaskId(null), []);
	const handleSelectTask = useCallback((id: string) => selectTask(id), [selectTask]);
	const handleToggleReplay = useCallback(() => {
		const state = useAppStore.getState();
		state.setReplayMode(!state.replayMode);
	}, []);
	const handleExitReplay = useCallback(() => setReplayMode(false), [setReplayMode]);
	const handleOpenThesis = useCallback(
		(thesisId: string, options?: DrawerNavOptions) => {
			const currentTaskId = useAppStore.getState().selectedTaskId;
			if (currentTaskId) openThesis(currentTaskId, thesisId, options);
		},
		[openThesis],
	);
	const handleSelectDemo = useCallback((id: string, replay: boolean) => selectTask(id, { replay }), [selectTask]);
	const handleSubmitPrompt = useCallback(
		(prompt: string, selectedAgents?: string[]) => {
			void createTask(prompt, selectedAgents);
		},
		[createTask],
	);
	const handleOpenFindingFromFinding = useCallback(
		(findingId: string) => {
			const state = useAppStore.getState();
			const graphSource = state.replayMode ? state.activeGraphState : (state.activeGraphState ?? state.archivedState);
			const liveFindings = graphSource?.findings ?? state.findingOverlay?.allFindings ?? [];
			const f = liveFindings.find((x) => x.id === findingId);
			if (f) navigateToFinding(f);
		},
		[navigateToFinding],
	);

	const handleOpenFindingFromThesis = useCallback(
		(findingId: string) => {
			const state = useAppStore.getState();
			const graph = state.activeGraphState ?? state.archivedState;
			if (!graph) return;
			const target = graph.findings.find((f) => f.id === findingId);
			if (!target) return;
			const currentThesisId = state.thesisOverlay?.thesisId;
			const thesisNumber = currentThesisId ? buildThesisIndexMap(graph.theses).get(currentThesisId) : undefined;
			const thesisLabel = thesisNumber !== undefined ? `T${thesisNumber}` : "Thesis";
			openFinding(target, graph.findings, graph.connections, {
				pushParent: true,
				parentLabel: thesisLabel,
			});
		},
		[openFinding],
	);

	return (
		<div className="flex h-dvh overflow-hidden bg-studio font-sans text-[14px] text-text-secondary antialiased">
			<a href="#main-content" inert={hasAnyModalOpen} className="sr-only focus:skip-link">
				Skip to main content
			</a>
			<Sidebar
				tasks={tasks}
				demoEntries={demoEntries}
				selectedTaskId={selectedTaskId}
				collapsed={sidebarCollapsed}
				mobileOpen={mobileSidebarOpen}
				desktopInert={hasAnyModalOpen}
				onToggle={toggleSidebar}
				onCloseMobile={handleCloseMobileSidebar}
				onSelectTask={handleSelectTask}
				onGoHome={deselectTask}
			/>
			<main
				id="main-content"
				tabIndex={-1}
				inert={hasAnyModalOpen}
				className="flex min-w-0 flex-1 flex-col overflow-hidden focus:outline-none"
			>
				{pollError && (
					<div role="alert" className="banner-warning justify-between">
						<span className="flex items-center gap-2.5">
							<span className="status-dot animate-pulse-slow" />
							{IS_DEMO_MODE ? "Unable to load recorded demo data" : "Unable to reach the server — data may be stale"}
						</span>
						<button
							type="button"
							onClick={retry}
							className="btn-ghost h-7 shrink-0 border-warning/30 px-2.5 py-0 text-[11.5px] text-warning hover:border-warning/60 hover:text-warning"
						>
							Retry
						</button>
					</div>
				)}
				{error && (
					<div role="alert" className="banner-error">
						{error}
						<button
							type="button"
							onClick={() => setError(null)}
							aria-label="Dismiss error"
							className="flex min-h-[28px] min-w-[28px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-sm border-none bg-transparent text-current opacity-80 transition-opacity hover:opacity-100"
						>
							<CloseIcon />
						</button>
					</div>
				)}
				{selectedTask ? (
					<ErrorBoundary resetKey={selectedTask.taskId} onError={handleTaskViewError} onReset={handleTaskViewReset}>
						<DrawerLayerProvider
							isTopmost={!thesisOverlay && !findingOverlay && !shortcutsOpen && !mobileSidebarOpen}
							restoreFocus={false}
						>
							<div className="relative flex h-full flex-1 flex-col overflow-hidden">
								<TaskView
									taskId={selectedTask.taskId}
									title={selectedTask.title}
									prompt={selectedTask.prompt}
									taskStatus={selectedTask.status}
									isRunning={isRunning}
									archivedState={archivedState}
									archivedError={archivedError}
									startedAt={selectedTask.startedAt}
									completedAt={selectedTask.completedAt}
									replayMode={replayMode}
									onToggleReplay={handleToggleReplay}
									onExitReplay={handleExitReplay}
									onRetryArchived={handleRetryArchived}
									onOpenThesis={handleOpenThesis}
									onOpenFinding={openFinding}
									onOpenMobileMenu={handleOpenMobileSidebar}
									onOpenShortcuts={handleOpenShortcuts}
								/>
							</div>
						</DrawerLayerProvider>
					</ErrorBoundary>
				) : isInitialLoadingView ? (
					<div role="status" className="flex flex-1 flex-col items-center justify-center gap-3">
						<span className="spinner-lg" aria-hidden="true" />
						<span className="text-[12px] text-text-tertiary">Loading Insight Swarm...</span>
					</div>
				) : isLoadFailedView ? (
					<div
						role="alert"
						className="m-auto flex max-w-md flex-col items-center gap-5 p-12 text-center animate-fade-in"
					>
						<div className="icon-circle-error">
							<span className="text-lg text-error" aria-hidden="true">
								!
							</span>
						</div>
						<div className="space-y-2">
							<h1 className="text-[18px] font-semibold text-text-primary">
								{IS_DEMO_MODE ? "Unable to load recorded demo data" : "Unable to load analyses"}
							</h1>
							<p className="text-body-secondary">
								{IS_DEMO_MODE
									? "Recorded demo data could not be loaded. Check your connection and try again."
									: "Could not reach the server to load this analysis. Check your connection and try again."}
							</p>
						</div>
						<div className="flex items-center gap-2.5">
							<button type="button" onClick={retry} className="btn-primary px-5 py-2">
								Retry
							</button>
							<button type="button" onClick={deselectTask} className="btn-ghost px-4 py-2">
								{IS_DEMO_MODE ? "Go to Demo Gallery" : "Go to home"}
							</button>
						</div>
					</div>
				) : isNotFoundView ? (
					<div className="m-auto flex max-w-md flex-col items-center gap-6 p-12 text-center">
						<h1 className="text-[18px] font-semibold text-text-primary">Analysis not found</h1>
						<p className="text-body-secondary">
							The analysis you&apos;re looking for doesn&apos;t exist or may have been removed.
						</p>
						<button type="button" onClick={deselectTask} className="btn-primary px-6 py-2.5">
							{IS_DEMO_MODE ? "Go to Demo Gallery" : "Go to home"}
						</button>
					</div>
				) : (
					<div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
						<header className="flex items-center justify-between border-b border-border bg-panel/85 px-4 py-2 backdrop-blur-sm lg:hidden">
							<button
								type="button"
								onClick={handleOpenMobileSidebar}
								aria-label="Open navigation menu"
								className="flex h-8 w-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center justify-center rounded-md border border-border bg-surface/80 text-text-secondary transition-colors hover:border-border-light hover:bg-surface hover:text-text-primary"
							>
								<MenuIcon />
							</button>
							<span className="text-[13px] font-medium text-text-primary">Insight Swarm</span>
							<ThemeToggle />
						</header>
						<div className="pointer-events-none absolute right-5 top-3.5 z-10 hidden lg:block">
							<ThemeToggle className="pointer-events-auto" />
						</div>
						<HomePrompt
							creating={creating}
							demoEntries={demoEntries}
							demoLoading={!initialLoaded}
							demoError={loadFailed}
							onRetryDemo={retry}
							onSubmit={handleSubmitPrompt}
							onSelectDemo={handleSelectDemo}
						/>
					</div>
				)}
			</main>
			{thesisOverlay && (
				<ErrorBoundary
					resetKey={`${thesisOverlay.taskId}:${thesisOverlay.thesisId}`}
					fallback={(err, reset) => (
						<DrawerErrorFallback
							title="Unable to display thesis"
							error={err}
							onRetry={reset}
							restoreFocus={false}
							onClose={() => {
								reset();
								closeThesis();
							}}
						/>
					)}
				>
					<DrawerLayerProvider isTopmost={!findingOverlay && !shortcutsOpen && !mobileSidebarOpen} restoreFocus={false}>
						<Suspense fallback={null}>
							<ThesisDetailView
								taskId={thesisOverlay.taskId}
								thesisId={thesisOverlay.thesisId}
								onClose={closeThesis}
								onOpenFinding={handleOpenFindingFromThesis}
								onFocusOnGraph={focusThesisOnGraph}
								canGoBack={canGoBack}
								backLabel={backLabel}
								onGoBack={goBackDrawer}
							/>
						</Suspense>
					</DrawerLayerProvider>
				</ErrorBoundary>
			)}
			{findingOverlay && (
				<ErrorBoundary
					resetKey={findingOverlay.finding.id}
					fallback={(err, reset) => (
						<DrawerErrorFallback
							title="Unable to display finding"
							error={err}
							onRetry={reset}
							restoreFocus={false}
							onClose={() => {
								reset();
								closeFinding();
							}}
						/>
					)}
				>
					<DrawerLayerProvider
						isTopmost={!shortcutsOpen && !mobileSidebarOpen}
						hideBackdrop={Boolean(thesisOverlay)}
						restoreFocus={false}
					>
						<Suspense fallback={null}>
							<FindingDetail
								taskId={selectedTaskId ?? undefined}
								finding={findingOverlay.finding}
								allFindings={findingOverlay.allFindings}
								allConnections={findingOverlay.allConnections}
								onClose={closeFinding}
								onOpenFinding={handleOpenFindingFromFinding}
								onFocusOnGraph={focusFindingOnGraph}
								canGoBack={canGoBack}
								backLabel={backLabel}
								onGoBack={goBackDrawer}
							/>
						</Suspense>
					</DrawerLayerProvider>
				</ErrorBoundary>
			)}
			{shortcutsOpen && (
				<ErrorBoundary
					resetKey="shortcuts"
					fallback={(err, reset) => (
						<DrawerErrorFallback
							title="Unable to display keyboard shortcuts"
							error={err}
							onRetry={reset}
							restoreFocus={false}
							onClose={() => {
								reset();
								handleCloseShortcuts();
							}}
						/>
					)}
				>
					<Suspense fallback={null}>
						<KeyboardShortcutsModal onClose={handleCloseShortcuts} restoreFocus={false} />
					</Suspense>
				</ErrorBoundary>
			)}
			<ToastContainer />
		</div>
	);
}
