import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useRef } from "react";
import { isComposingEvent } from "../lib/dom";

export type RovingOrientation = "horizontal" | "vertical" | "both";

export interface NextRovingIndexParams {
	key: string;
	currentIndex: number;
	count: number;
	orientation?: RovingOrientation;
	loop?: boolean;
	isDisabled?: (index: number) => boolean;
}

function findFirstEnabled(count: number, isDisabled?: (index: number) => boolean): number | null {
	for (let i = 0; i < count; i++) {
		if (!isDisabled?.(i)) return i;
	}
	return null;
}

function findLastEnabled(count: number, isDisabled?: (index: number) => boolean): number | null {
	for (let i = count - 1; i >= 0; i--) {
		if (!isDisabled?.(i)) return i;
	}
	return null;
}

function getNavigationDirection(
	key: string,
	orientation: RovingOrientation,
): "next" | "prev" | "first" | "last" | null {
	if (key === "Home") return "first";
	if (key === "End") return "last";

	const allowHorizontal = orientation === "horizontal" || orientation === "both";
	const allowVertical = orientation === "vertical" || orientation === "both";

	if ((allowHorizontal && key === "ArrowRight") || (allowVertical && key === "ArrowDown")) {
		return "next";
	}
	if ((allowHorizontal && key === "ArrowLeft") || (allowVertical && key === "ArrowUp")) {
		return "prev";
	}
	return null;
}

export function getNextRovingIndex({
	key,
	currentIndex,
	count,
	orientation = "horizontal",
	loop = true,
	isDisabled,
}: NextRovingIndexParams): number | null {
	if (count <= 0) return null;

	const direction = getNavigationDirection(key, orientation);
	if (!direction) return null;

	if (direction === "first") return findFirstEnabled(count, isDisabled);
	if (direction === "last") return findLastEnabled(count, isDisabled);

	const step = direction === "next" ? 1 : -1;
	if (currentIndex < 0 || currentIndex >= count) {
		return step === 1 ? findFirstEnabled(count, isDisabled) : findLastEnabled(count, isDisabled);
	}

	for (let offset = 1; offset <= count; offset++) {
		const raw = currentIndex + step * offset;
		if (!loop && (raw < 0 || raw >= count)) {
			return null;
		}
		const candidate = ((raw % count) + count) % count;
		if (!isDisabled?.(candidate)) {
			return candidate;
		}
	}

	return null;
}

export interface RovingKeyEvent {
	key: string;
	metaKey?: boolean;
	ctrlKey?: boolean;
	altKey?: boolean;
	isComposing?: boolean;
	keyCode?: number;
	nativeEvent?: { isComposing?: boolean; keyCode?: number };
	preventDefault: () => void;
}

export interface RovingKeyDownOptions {
	currentIndex: number;
	count: number;
	orientation?: RovingOrientation;
	loop?: boolean;
	isDisabled?: (index: number) => boolean;
	getElement?: (index: number) => { focus: () => void } | null | undefined;
	onNavigate?: (nextIndex: number) => void;
}

export function handleRovingKeyDown(event: RovingKeyEvent, options: RovingKeyDownOptions): number | null {
	if (event.metaKey || event.ctrlKey || event.altKey) return null;
	const composingSource = event.nativeEvent ?? event;
	if (isComposingEvent(composingSource)) return null;

	const nextIndex = getNextRovingIndex({
		key: event.key,
		currentIndex: options.currentIndex,
		count: options.count,
		orientation: options.orientation,
		loop: options.loop,
		isDisabled: options.isDisabled,
	});
	if (nextIndex === null) return null;

	event.preventDefault();
	options.getElement?.(nextIndex)?.focus();
	options.onNavigate?.(nextIndex);
	return nextIndex;
}

export interface UseRovingTabIndexOptions {
	count: number;
	activeIndex: number;
	orientation?: RovingOrientation;
	loop?: boolean;
	isDisabled?: (index: number) => boolean;
	onSelect?: (index: number) => void;
}

export function useRovingTabIndex({
	count,
	activeIndex,
	orientation = "horizontal",
	loop = true,
	isDisabled,
	onSelect,
}: UseRovingTabIndexOptions) {
	const itemRefs = useRef<Array<HTMLElement | null>>([]);
	if (itemRefs.current.length > count) {
		itemRefs.current.length = count;
	}

	const optionsRef = useRef({ count, orientation, loop, isDisabled, onSelect });
	optionsRef.current = { count, orientation, loop, isDisabled, onSelect };

	const resolvedActiveIndex =
		activeIndex >= 0 && activeIndex < count && !isDisabled?.(activeIndex)
			? activeIndex
			: (findFirstEnabled(count, isDisabled) ?? 0);

	const getTabIndex = useCallback(
		(index: number): 0 | -1 => (index === resolvedActiveIndex ? 0 : -1),
		[resolvedActiveIndex],
	);

	const onKeyDown = useCallback((index: number, event: ReactKeyboardEvent<HTMLElement>) => {
		const current = optionsRef.current;
		return handleRovingKeyDown(event, {
			currentIndex: index,
			count: current.count,
			orientation: current.orientation,
			loop: current.loop,
			isDisabled: current.isDisabled,
			getElement: (targetIdx) => itemRefs.current[targetIdx],
			onNavigate: current.onSelect,
		});
	}, []);

	const getItemProps = useCallback(
		(index: number) => ({
			ref: (el: HTMLElement | null) => {
				itemRefs.current[index] = el;
			},
			tabIndex: getTabIndex(index),
			onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
				onKeyDown(index, event);
			},
		}),
		[getTabIndex, onKeyDown],
	);

	return {
		activeIndex: resolvedActiveIndex,
		getTabIndex,
		onKeyDown,
		getItemProps,
	};
}
