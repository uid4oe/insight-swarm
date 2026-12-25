import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { isAbortError } from "../../lib/api";
import { IS_DEMO_MODE } from "../../lib/config";
import { submitFollowup } from "../../lib/data-source";
import { isComposingEvent } from "../../lib/dom";
import { buildFindingIndexMap, buildThesisIndexMap } from "../../lib/emergence-analytics";
import { tokenizeInlineMarkdown } from "../../lib/markdown-inline";
import { getSuggestedQuestions } from "../../lib/suggested-questions";
import type { StructuredSummary, TaskState } from "../../lib/types";
import { CheckIcon, CopyIcon } from "../common/Icons";

interface Message {
	id: string;
	role: "user" | "assistant";
	content: string;
}

interface Props {
	taskId: string;
	taskState?: TaskState | null;
	summary?: StructuredSummary | null;
	onOpenThesis?: (thesisId: string) => void;
	onOpenFinding?: (findingId: string) => void;
}

const MAX_QUESTION_LENGTH = 1000;
const ENTITY_REF_RE = /(?<![\w/.=?&#-])(T[1-9]\d?|#[1-9]\d{0,3})(?![\w/-])/g;
const OPENING_PUNCT_RE = /[([{"'\u201C]$/;
const TRAILING_PUNCT_RE = /^[,.:;!?)\]}"'\u201D]/;

type InlineNode = string | React.ReactElement;

interface EntityRefContext {
	thesisIdByLabel: Map<string, string>;
	findingIdByNumber: Map<string, string>;
	onOpenThesis?: (thesisId: string) => void;
	onOpenFinding?: (findingId: string) => void;
}

function getEntityPillMargins(src: string, start: number, end: number): string {
	const before = start > 0 ? src[start - 1] : "";
	const after = end < src.length ? src[end] : "";
	const left = before === "" || OPENING_PUNCT_RE.test(before) ? "" : "ml-0.5";
	const right = after === "" || TRAILING_PUNCT_RE.test(after) ? "" : "mr-0.5";
	return `${left} ${right}`.trim();
}

function renderTextWithEntityRefs(text: string, refs: EntityRefContext, keyPrefix: string): InlineNode[] {
	const canLinkThesis = Boolean(refs.onOpenThesis && refs.thesisIdByLabel.size > 0 && text.includes("T"));
	const canLinkFinding = Boolean(refs.onOpenFinding && refs.findingIdByNumber.size > 0 && text.includes("#"));
	if (!canLinkThesis && !canLinkFinding) {
		return [text];
	}
	const out: InlineNode[] = [];
	let lastIdx = 0;

	for (const match of text.matchAll(ENTITY_REF_RE)) {
		const token = match[1];
		const idx = match.index ?? 0;
		const endIdx = idx + match[0].length;
		const marginClass = getEntityPillMargins(text, idx, endIdx);

		if (token.startsWith("T") && refs.onOpenThesis) {
			const thesisId = refs.thesisIdByLabel.get(token);
			if (!thesisId) continue;
			if (idx > lastIdx) out.push(text.slice(lastIdx, idx));
			const openThesis = refs.onOpenThesis;
			out.push(
				<button
					key={`${keyPrefix}-t-${idx}`}
					type="button"
					onClick={() => openThesis(thesisId)}
					className={`${marginClass ? `${marginClass} ` : ""}inline-flex cursor-pointer items-center rounded bg-thesis/15 px-1.5 py-0.5 font-mono text-[11px] font-bold text-thesis transition-colors hover:bg-thesis/25`}
					title={`Open thesis ${token}`}
				>
					{token}
				</button>,
			);
			lastIdx = endIdx;
		} else if (token.startsWith("#") && refs.onOpenFinding) {
			const findingId = refs.findingIdByNumber.get(token);
			if (!findingId) continue;
			if (idx > lastIdx) out.push(text.slice(lastIdx, idx));
			const openFinding = refs.onOpenFinding;
			out.push(
				<button
					key={`${keyPrefix}-f-${idx}`}
					type="button"
					onClick={() => openFinding(findingId)}
					className={`${marginClass ? `${marginClass} ` : ""}inline-flex cursor-pointer items-center rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-accent transition-colors hover:bg-accent/25`}
					title={`Open finding ${token}`}
				>
					{token}
				</button>,
			);
			lastIdx = endIdx;
		}
	}

	if (lastIdx === 0) return [text];
	if (lastIdx < text.length) out.push(text.slice(lastIdx));
	return out;
}

function parseInline(text: string, refs: EntityRefContext): InlineNode[] {
	const tokens = tokenizeInlineMarkdown(text);
	const nodes: InlineNode[] = [];

	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		switch (token.kind) {
			case "text":
				nodes.push(...renderTextWithEntityRefs(token.text, refs, `p-${i}`));
				break;
			case "escape":
				nodes.push(token.text);
				break;
			case "link":
				nodes.push(
					<a
						key={`link-${i}`}
						href={token.href}
						target="_blank"
						rel="noopener noreferrer"
						className={
							token.bare
								? "text-accent underline decoration-accent/40 hover:decoration-accent break-all"
								: "text-accent underline decoration-accent/40 hover:decoration-accent"
						}
					>
						{token.label}
					</a>,
				);
				break;
			case "bold":
				nodes.push(
					<strong key={`b-${i}`} className="font-semibold text-text-primary">
						{renderTextWithEntityRefs(token.text, refs, `b-${i}`)}
					</strong>,
				);
				break;
			case "italic":
				nodes.push(<em key={`i-${i}`}>{renderTextWithEntityRefs(token.text, refs, `i-${i}`)}</em>);
				break;
			case "code":
				nodes.push(
					<code key={`c-${i}`} className="rounded-sm bg-surface px-1 py-0.5 font-mono text-[11.5px] text-text-primary">
						{token.text}
					</code>,
				);
				break;
		}
	}

	return nodes;
}

interface MarkdownLine {
	id: string;
	text: string;
}

interface MarkdownBlock {
	id: string;
	kind: "h2" | "h3" | "ul" | "ol" | "p";
	lines: MarkdownLine[];
}

function parseMarkdownBlocks(text: string): MarkdownBlock[] {
	const rawLines = text.split("\n");
	const blocks: MarkdownBlock[] = [];
	let currentList: MarkdownBlock | null = null;
	let blockIdx = 0;
	let lineIdx = 0;

	const flushList = () => {
		if (currentList) {
			blocks.push(currentList);
			currentList = null;
		}
	};

	for (const raw of rawLines) {
		const line = raw.trim();
		if (!line) {
			flushList();
			continue;
		}
		if (line.startsWith("### ")) {
			flushList();
			blocks.push({ id: `h3-${blockIdx++}`, kind: "h3", lines: [{ id: `l-${lineIdx++}`, text: line.slice(4) }] });
		} else if (line.startsWith("## ")) {
			flushList();
			blocks.push({ id: `h2-${blockIdx++}`, kind: "h2", lines: [{ id: `l-${lineIdx++}`, text: line.slice(3) }] });
		} else if (/^[-•*]\s+/.test(line)) {
			const item = { id: `l-${lineIdx++}`, text: line.replace(/^[-•*]\s+/, "") };
			if (currentList?.kind === "ul") {
				currentList.lines.push(item);
			} else {
				flushList();
				currentList = { id: `ul-${blockIdx++}`, kind: "ul", lines: [item] };
			}
		} else if (/^\d+\.\s+/.test(line)) {
			const item = { id: `l-${lineIdx++}`, text: line.replace(/^\d+\.\s+/, "") };
			if (currentList?.kind === "ol") {
				currentList.lines.push(item);
			} else {
				flushList();
				currentList = { id: `ol-${blockIdx++}`, kind: "ol", lines: [item] };
			}
		} else {
			flushList();
			blocks.push({ id: `p-${blockIdx++}`, kind: "p", lines: [{ id: `l-${lineIdx++}`, text: line }] });
		}
	}
	flushList();
	return blocks;
}

const MarkdownText = memo(function MarkdownText({ text, refs }: { text: string; refs: EntityRefContext }) {
	const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
	return (
		<div className="space-y-2">
			{blocks.map((block) => {
				if (block.kind === "h2") {
					return (
						<h3 key={block.id} className="pt-1 text-[13.5px] font-semibold text-text-primary">
							{parseInline(block.lines[0].text, refs)}
						</h3>
					);
				}
				if (block.kind === "h3") {
					return (
						<h4 key={block.id} className="pt-0.5 text-[12.5px] font-semibold text-text-primary">
							{parseInline(block.lines[0].text, refs)}
						</h4>
					);
				}
				if (block.kind === "ul") {
					return (
						<ul key={block.id} className="list-disc space-y-1 pl-4 leading-relaxed">
							{block.lines.map((item) => (
								<li key={item.id}>{parseInline(item.text, refs)}</li>
							))}
						</ul>
					);
				}
				if (block.kind === "ol") {
					return (
						<ol key={block.id} className="list-decimal space-y-1 pl-4 leading-relaxed">
							{block.lines.map((item) => (
								<li key={item.id}>{parseInline(item.text, refs)}</li>
							))}
						</ol>
					);
				}
				return (
					<p key={block.id} className="leading-relaxed">
						{parseInline(block.lines[0].text, refs)}
					</p>
				);
			})}
		</div>
	);
});

function CopyAnswerButton({
	content,
	resetKey,
	onCopied,
}: {
	content: string;
	resetKey: string;
	onCopied?: () => void;
}) {
	const { copied, triggerCopy } = useCopyFeedback(resetKey);

	return (
		<button
			type="button"
			onClick={() => {
				void triggerCopy(content, "Answer copied to clipboard", "Could not copy answer").then((ok) => {
					if (ok) onCopied?.();
				});
			}}
			className="inline-flex min-h-[28px] cursor-pointer items-center gap-1 rounded-md border border-border/60 bg-surface/50 px-2 text-[10.5px] font-medium text-text-quaternary transition-colors hover:border-border-light hover:bg-surface hover:text-text-primary pointer-coarse:min-h-11"
			aria-label={copied ? "Copied answer" : "Copy answer"}
			title="Copy answer"
		>
			{copied ? <CheckIcon className="h-3 w-3 text-success" /> : <CopyIcon className="h-3 w-3" />}
			<span>{copied ? "Copied" : "Copy"}</span>
		</button>
	);
}

export const FollowupChat = memo(function FollowupChat({
	taskId,
	taskState = null,
	summary = null,
	onOpenThesis,
	onOpenFinding,
}: Props) {
	const [expanded, setExpanded] = useState(false);
	const [messages, setMessages] = useState<Message[]>([]);
	const [input, setInput] = useState("");
	const [loading, setLoading] = useState(false);
	const [statusAnnouncement, setStatusAnnouncement] = useState("");
	const panelId = useId();
	const containerRef = useRef<HTMLDivElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const latestTurnRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const toggleBtnRef = useRef<HTMLButtonElement>(null);
	const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const inFlightRef = useRef(false);
	const isExpandedRef = useRef(false);
	const msgSeqRef = useRef(0);

	const announceStatus = useCallback((message: string) => {
		if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
		setStatusAnnouncement(message);
		statusTimerRef.current = setTimeout(() => {
			statusTimerRef.current = null;
			setStatusAnnouncement("");
		}, 3000);
	}, []);

	// Reset dock state & abort in-flight request when switching tasks
	// biome-ignore lint/correctness/useExhaustiveDependencies: taskId is the intended reset trigger
	useEffect(() => {
		abortRef.current?.abort();
		abortRef.current = null;
		inFlightRef.current = false;
		if (statusTimerRef.current) {
			clearTimeout(statusTimerRef.current);
			statusTimerRef.current = null;
		}
		setExpanded(false);
		setMessages([]);
		setInput("");
		setLoading(false);
		setStatusAnnouncement("");
	}, [taskId]);

	const suggestedQuestions = useMemo(
		() => (IS_DEMO_MODE ? getSuggestedQuestions(taskState, summary) : []),
		[taskState, summary],
	);

	const remainingSuggested = useMemo(() => {
		if (!IS_DEMO_MODE || messages.length === 0) return [];
		const asked = new Set(messages.filter((m) => m.role === "user").map((m) => m.content.trim().toLowerCase()));
		return suggestedQuestions.filter((q) => !asked.has(q.trim().toLowerCase())).slice(0, 2);
	}, [messages, suggestedQuestions]);

	const thesisIdByLabel = useMemo(() => {
		const map = new Map<string, string>();
		const indexMap = buildThesisIndexMap(taskState?.theses ?? []);
		for (const [id, num] of indexMap) {
			map.set(`T${num}`, id);
		}
		return map;
	}, [taskState?.theses]);

	const findingIdByNumber = useMemo(() => {
		const map = new Map<string, string>();
		const findings = taskState?.findings ?? [];
		const indexMap = buildFindingIndexMap(findings);
		for (const [id, num] of indexMap) {
			map.set(`#${num}`, id);
		}
		return map;
	}, [taskState?.findings]);

	const entityRefs = useMemo<EntityRefContext>(
		() => ({
			thesisIdByLabel,
			findingIdByNumber,
			onOpenThesis,
			onOpenFinding,
		}),
		[thesisIdByLabel, findingIdByNumber, onOpenThesis, onOpenFinding],
	);

	// When a new assistant answer arrives, anchor the start of the latest turn in view so its headline stays readable.
	useEffect(() => {
		if (!expanded) return;
		const container = scrollRef.current;
		if (!container) return;

		const lastMsg = messages[messages.length - 1];
		if (!loading && lastMsg?.role === "assistant" && latestTurnRef.current) {
			const delta = latestTurnRef.current.getBoundingClientRect().top - container.getBoundingClientRect().top;
			container.scrollTop = Math.max(0, container.scrollTop + delta - 12);
		} else {
			container.scrollTop = container.scrollHeight;
		}
	}, [messages, loading, expanded]);

	const askQuestion = useCallback(
		async (rawQuestion: string) => {
			const question = rawQuestion.trim().slice(0, MAX_QUESTION_LENGTH);
			if (!question || inFlightRef.current) return;

			inFlightRef.current = true;
			setExpanded(true);
			setInput("");
			const userId = `u-${++msgSeqRef.current}`;
			setMessages((prev) => [...prev, { id: userId, role: "user", content: question }]);
			setLoading(true);

			abortRef.current?.abort();
			const controller = new AbortController();
			abortRef.current = controller;

			try {
				const { answer } = await submitFollowup(taskId, question, taskState, summary, controller.signal);
				if (controller.signal.aborted) return;
				const assistantId = `a-${++msgSeqRef.current}`;
				setMessages((prev) => [...prev, { id: assistantId, role: "assistant", content: answer }]);
			} catch (err) {
				if (isAbortError(err, controller.signal)) return;
				const errId = `e-${++msgSeqRef.current}`;
				setMessages((prev) => [
					...prev,
					{ id: errId, role: "assistant", content: "Sorry, I couldn't generate an answer. Please try again." },
				]);
			} finally {
				if (abortRef.current === controller) {
					abortRef.current = null;
					inFlightRef.current = false;
					if (!controller.signal.aborted) {
						setLoading(false);
					}
				}
			}
		},
		[taskId, taskState, summary],
	);

	const handleSubmit = (e?: React.FormEvent) => {
		e?.preventDefault();
		void askQuestion(input);
	};

	const handleClear = () => {
		abortRef.current?.abort();
		abortRef.current = null;
		inFlightRef.current = false;
		setMessages([]);
		setLoading(false);
		announceStatus("Follow-up conversation cleared.");
		inputRef.current?.focus();
	};

	useEffect(() => {
		return () => {
			abortRef.current?.abort();
			abortRef.current = null;
			inFlightRef.current = false;
			if (statusTimerRef.current) {
				clearTimeout(statusTimerRef.current);
				statusTimerRef.current = null;
			}
		};
	}, []);

	const hasSuggested = IS_DEMO_MODE && messages.length === 0 && suggestedQuestions.length > 0;
	const hasExpandableContent = hasSuggested || messages.length > 0;
	const isExpanded = expanded && hasExpandableContent;
	isExpandedRef.current = isExpanded;

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		const handleKeyDown = (e: KeyboardEvent) => {
			if (isComposingEvent(e)) return;
			if (e.key !== "Escape") return;

			if (isExpandedRef.current) {
				setExpanded(false);
				e.stopPropagation();
				toggleBtnRef.current?.focus();
				return;
			}

			if (document.activeElement === inputRef.current) {
				e.stopPropagation();
				toggleBtnRef.current?.focus();
			}
		};

		container.addEventListener("keydown", handleKeyDown);
		return () => container.removeEventListener("keydown", handleKeyDown);
	}, []);

	let latestTurnAnchorIndex = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === "user") {
			latestTurnAnchorIndex = i;
			break;
		}
	}
	if (latestTurnAnchorIndex === -1 && messages.length > 0) {
		latestTurnAnchorIndex = messages.length - 1;
	}

	return (
		<div
			ref={containerRef}
			data-followup-chat={isExpanded ? "expanded" : "collapsed"}
			className="flex shrink-0 flex-col border-t border-border bg-panel/95"
		>
			<div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
				{statusAnnouncement}
			</div>

			{/* Compact dock header bar */}
			<div className="flex items-center justify-between gap-2 px-3.5 py-1">
				{hasExpandableContent ? (
					<button
						ref={toggleBtnRef}
						type="button"
						aria-expanded={isExpanded}
						aria-controls={panelId}
						onClick={() => setExpanded((v) => !v)}
						className="flex min-h-[28px] min-w-0 cursor-pointer items-center gap-1.5 border-none bg-transparent p-0 text-left text-[11px] font-medium text-text-secondary transition-colors hover:text-text-primary pointer-coarse:min-h-11"
					>
						<svg
							aria-hidden="true"
							width="11"
							height="11"
							viewBox="0 0 12 12"
							fill="none"
							className={`shrink-0 text-text-quaternary transition-transform duration-200 ${isExpanded ? "rotate-180" : ""}`}
						>
							<path
								d="M2.5 7.5L6 4L9.5 7.5"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
								strokeLinejoin="round"
							/>
						</svg>
						<span className="truncate">Ask the Knowledge Graph</span>
						{!isExpanded && messages.length > 0 && (
							<span className="rounded-full bg-surface px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums text-text-tertiary">
								{messages.length}
							</span>
						)}
					</button>
				) : (
					<button
						ref={toggleBtnRef}
						type="button"
						onClick={() => inputRef.current?.focus()}
						className="flex min-h-[28px] min-w-0 cursor-pointer items-center gap-1.5 border-none bg-transparent p-0 text-left text-[11px] font-medium text-text-secondary transition-colors hover:text-text-primary pointer-coarse:min-h-11"
					>
						<span className="truncate">Ask the Knowledge Graph</span>
					</button>
				)}

				<div className="flex shrink-0 items-center gap-1.5">
					{IS_DEMO_MODE && (
						<span className="rounded-full border border-accent/25 bg-accent/10 px-2 py-0.5 font-mono text-[9.5px] text-accent">
							Offline Graph RAG
						</span>
					)}
					{isExpanded && messages.length > 0 && (
						<button
							type="button"
							onClick={handleClear}
							className="inline-flex min-h-[28px] cursor-pointer items-center rounded-md border border-transparent bg-transparent px-2 text-[10.5px] text-text-quaternary transition-colors hover:border-border hover:text-text-secondary pointer-coarse:min-h-11"
						>
							Clear
						</button>
					)}
				</div>
			</div>

			{/* Expanded body: suggested chips or persistent polite message log */}
			<div id={panelId} className={`collapse-grid ${isExpanded ? "collapse-grid-open border-t border-border/40" : ""}`}>
				<div className="overflow-hidden">
					{hasSuggested && (
						<div
							inert={!isExpanded}
							aria-hidden={!isExpanded}
							className="scrollbar-thin overscroll-contain max-h-[38dvh] overflow-y-auto px-3.5 py-2.5 lg:max-h-[320px]"
						>
							<div className="flex flex-wrap gap-1.5">
								{suggestedQuestions.map((q) => (
									<button
										key={q}
										type="button"
										disabled={loading}
										onClick={() => void askQuestion(q)}
										className="min-h-[28px] cursor-pointer rounded-md border border-border/80 bg-surface/50 px-2.5 py-1 text-left text-[11px] text-text-secondary transition-colors hover:border-accent/40 hover:bg-surface hover:text-text-primary disabled:cursor-default disabled:opacity-50 pointer-coarse:min-h-10"
									>
										{q}
									</button>
								))}
							</div>
						</div>
					)}

					<div
						ref={scrollRef}
						role="log"
						aria-live="polite"
						aria-label="Follow-up conversation"
						inert={messages.length > 0 && !isExpanded}
						aria-hidden={messages.length > 0 && !isExpanded}
						className={
							messages.length > 0
								? "scrollbar-thin overscroll-contain max-h-[38dvh] overflow-y-auto px-4 pt-3 pb-2 lg:max-h-[320px]"
								: "h-0 overflow-hidden"
						}
					>
						{messages.length > 0 && (
							<div className="space-y-4">
								{messages.map((msg, idx) => (
									<div key={msg.id} ref={idx === latestTurnAnchorIndex ? latestTurnRef : undefined}>
										{msg.role === "user" ? (
											<div className="flex justify-end">
												<div className="max-w-[85%] rounded-md rounded-br-sm bg-surface px-3 py-2 text-[12.5px] text-text-primary">
													{msg.content}
												</div>
											</div>
										) : (
											<div className="space-y-1.5 text-[12.5px] leading-relaxed text-text-secondary">
												<MarkdownText text={msg.content} refs={entityRefs} />
												<div className="flex justify-end">
													<CopyAnswerButton
														content={msg.content}
														resetKey={`${taskId}:${msg.id}`}
														onCopied={() => announceStatus("Answer copied to clipboard.")}
													/>
												</div>
											</div>
										)}
									</div>
								))}
								{loading && (
									<div className="flex items-center gap-2 text-[12.5px] text-text-tertiary">
										<span aria-hidden="true" className="spinner" />
										Thinking...
									</div>
								)}
							</div>
						)}
					</div>

					{IS_DEMO_MODE && messages.length > 0 && !loading && remainingSuggested.length > 0 && (
						<div
							inert={!isExpanded}
							aria-hidden={!isExpanded}
							className="scrollbar-none flex items-center gap-1.5 overflow-x-auto border-t border-border/30 px-3.5 py-1.5"
						>
							{remainingSuggested.map((q) => (
								<button
									key={q}
									type="button"
									onClick={() => void askQuestion(q)}
									className="inline-flex min-h-[28px] max-w-[260px] shrink-0 cursor-pointer items-center rounded-md border border-border/70 bg-surface/45 px-2.5 py-1 text-[10.5px] text-text-tertiary transition-colors hover:border-accent/40 hover:bg-surface hover:text-text-primary pointer-coarse:min-h-10"
									title={q}
								>
									<span className="truncate">{q}</span>
								</button>
							))}
						</div>
					)}
				</div>
			</div>

			{/* Compact single-line input bar */}
			<form onSubmit={handleSubmit} className="px-3 pt-0.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
				<div className="flex items-center gap-2 rounded-xl border border-control-border bg-surface/40 px-3 py-1.5 transition-[border-color,background-color,box-shadow] focus-within:border-accent/75 focus-within:bg-surface/65 focus-within:ring-2 focus-within:ring-accent/25">
					<input
						ref={inputRef}
						id="followup-question"
						name="followup-question"
						type="text"
						value={input}
						onFocus={() => setExpanded(true)}
						onChange={(e) => setInput(e.target.value)}
						onKeyDown={(e) => {
							if (e.key !== "Enter") return;
							if (isComposingEvent(e.nativeEvent)) {
								e.preventDefault();
								return;
							}
							e.preventDefault();
							void askQuestion(input);
						}}
						placeholder={
							IS_DEMO_MODE
								? "Ask about findings, theses, or risks..."
								: "Ask a follow-up question about this analysis..."
						}
						disabled={loading}
						maxLength={MAX_QUESTION_LENGTH}
						aria-label="Follow-up question"
						className="min-h-[28px] min-w-0 flex-1 bg-transparent text-base text-text-primary placeholder:text-text-quaternary focus:outline-none lg:text-[12.5px] pointer-coarse:min-h-[36px] pointer-coarse:text-base"
					/>
					<button
						type="submit"
						disabled={!input.trim() || loading}
						className="flex h-7 w-7 min-h-[28px] min-w-[28px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-white transition-colors hover:bg-primary-hover disabled:cursor-default disabled:opacity-25 pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
						aria-label="Send"
					>
						<svg
							aria-hidden="true"
							width="12"
							height="12"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							<path d="M5 12h14M12 5l7 7-7 7" />
						</svg>
					</button>
				</div>
			</form>
		</div>
	);
});
