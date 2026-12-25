import { describe, expect, it, vi } from "vitest";
import { getNextRovingIndex, handleRovingKeyDown, type RovingKeyEvent } from "./useRovingTabIndex";

function makeKeyEvent(overrides: Partial<RovingKeyEvent> & { key: string }) {
	return {
		preventDefault: vi.fn<() => void>(),
		...overrides,
	};
}

describe("getNextRovingIndex", () => {
	it("moves horizontally and wraps around when loop is enabled", () => {
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 0, count: 4 })).toBe(1);
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 3, count: 4 })).toBe(0);
		expect(getNextRovingIndex({ key: "ArrowLeft", currentIndex: 0, count: 4 })).toBe(3);
		expect(getNextRovingIndex({ key: "ArrowLeft", currentIndex: 2, count: 4 })).toBe(1);
	});

	it("ignores vertical keys in horizontal orientation", () => {
		expect(getNextRovingIndex({ key: "ArrowDown", currentIndex: 1, count: 4, orientation: "horizontal" })).toBeNull();
		expect(getNextRovingIndex({ key: "ArrowUp", currentIndex: 1, count: 4, orientation: "horizontal" })).toBeNull();
	});

	it("moves vertically and ignores horizontal keys in vertical orientation", () => {
		expect(getNextRovingIndex({ key: "ArrowDown", currentIndex: 0, count: 3, orientation: "vertical" })).toBe(1);
		expect(getNextRovingIndex({ key: "ArrowDown", currentIndex: 2, count: 3, orientation: "vertical" })).toBe(0);
		expect(getNextRovingIndex({ key: "ArrowUp", currentIndex: 0, count: 3, orientation: "vertical" })).toBe(2);
		expect(getNextRovingIndex({ key: "ArrowLeft", currentIndex: 1, count: 3, orientation: "vertical" })).toBeNull();
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 1, count: 3, orientation: "vertical" })).toBeNull();
	});

	it("supports all four arrow keys when orientation is both", () => {
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 0, count: 3, orientation: "both" })).toBe(1);
		expect(getNextRovingIndex({ key: "ArrowDown", currentIndex: 0, count: 3, orientation: "both" })).toBe(1);
		expect(getNextRovingIndex({ key: "ArrowLeft", currentIndex: 0, count: 3, orientation: "both" })).toBe(2);
		expect(getNextRovingIndex({ key: "ArrowUp", currentIndex: 0, count: 3, orientation: "both" })).toBe(2);
	});

	it("handles Home and End across orientations and skips disabled edge items", () => {
		const isDisabled = (i: number) => i === 0 || i === 4;
		expect(getNextRovingIndex({ key: "Home", currentIndex: 2, count: 5, isDisabled })).toBe(1);
		expect(getNextRovingIndex({ key: "End", currentIndex: 2, count: 5, isDisabled })).toBe(3);
	});

	it("skips consecutive disabled items including across wrap boundaries", () => {
		const isDisabled = (i: number) => i === 1 || i === 2 || i === 4;
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 0, count: 5, isDisabled })).toBe(3);
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 3, count: 5, isDisabled })).toBe(0);
		expect(getNextRovingIndex({ key: "ArrowLeft", currentIndex: 0, count: 5, isDisabled })).toBe(3);
		expect(getNextRovingIndex({ key: "ArrowLeft", currentIndex: 3, count: 5, isDisabled })).toBe(0);
	});

	it("stops at boundaries when loop is false", () => {
		const isDisabled = (i: number) => i === 3;
		expect(getNextRovingIndex({ key: "ArrowLeft", currentIndex: 0, count: 4, loop: false })).toBeNull();
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 3, count: 4, loop: false })).toBeNull();
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 2, count: 4, loop: false, isDisabled })).toBeNull();
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 1, count: 4, loop: false, isDisabled })).toBe(2);
	});

	it("returns null for empty lists, all-disabled lists, and unrelated keys", () => {
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 0, count: 0 })).toBeNull();
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 0, count: 3, isDisabled: () => true })).toBeNull();
		expect(getNextRovingIndex({ key: "Home", currentIndex: 0, count: 3, isDisabled: () => true })).toBeNull();
		expect(getNextRovingIndex({ key: "Enter", currentIndex: 0, count: 3 })).toBeNull();
		expect(getNextRovingIndex({ key: "Tab", currentIndex: 0, count: 3 })).toBeNull();
		expect(getNextRovingIndex({ key: "Escape", currentIndex: 0, count: 3 })).toBeNull();
	});

	it("returns currentIndex when it is the sole enabled item and loop is true", () => {
		const isDisabled = (i: number) => i !== 2;
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: 2, count: 4, isDisabled })).toBe(2);
		expect(getNextRovingIndex({ key: "ArrowLeft", currentIndex: 2, count: 4, isDisabled })).toBe(2);
	});

	it("recovers cleanly when currentIndex is out of range", () => {
		expect(getNextRovingIndex({ key: "ArrowRight", currentIndex: -1, count: 3 })).toBe(0);
		expect(getNextRovingIndex({ key: "ArrowLeft", currentIndex: -1, count: 3 })).toBe(2);
	});
});

describe("handleRovingKeyDown", () => {
	it("prevents default, focuses the target element, and invokes onNavigate", () => {
		const focusFns = [vi.fn(), vi.fn(), vi.fn()];
		const onNavigate = vi.fn();
		const event = makeKeyEvent({ key: "ArrowRight" });

		const next = handleRovingKeyDown(event, {
			currentIndex: 0,
			count: 3,
			getElement: (i) => ({ focus: focusFns[i] }),
			onNavigate,
		});

		expect(next).toBe(1);
		expect(event.preventDefault).toHaveBeenCalledTimes(1);
		expect(focusFns[1]).toHaveBeenCalledTimes(1);
		expect(onNavigate).toHaveBeenCalledWith(1);
	});

	it("ignores modifier keys and IME composing events without preventing default", () => {
		const onNavigate = vi.fn();
		for (const mods of [
			{ ctrlKey: true },
			{ metaKey: true },
			{ altKey: true },
			{ isComposing: true },
			{ keyCode: 229 },
			{ nativeEvent: { isComposing: true } },
		]) {
			const event = makeKeyEvent({ key: "ArrowRight", ...mods });
			const next = handleRovingKeyDown(event, { currentIndex: 0, count: 3, onNavigate });
			expect(next).toBeNull();
			expect(event.preventDefault).not.toHaveBeenCalled();
		}
		expect(onNavigate).not.toHaveBeenCalled();
	});

	it("does not prevent default for non-navigation keys or blocked boundaries", () => {
		const onNavigate = vi.fn();
		const spaceEvent = makeKeyEvent({ key: " " });
		expect(handleRovingKeyDown(spaceEvent, { currentIndex: 0, count: 3, onNavigate })).toBeNull();
		expect(spaceEvent.preventDefault).not.toHaveBeenCalled();

		const endEvent = makeKeyEvent({ key: "ArrowRight" });
		expect(handleRovingKeyDown(endEvent, { currentIndex: 2, count: 3, loop: false, onNavigate })).toBeNull();
		expect(endEvent.preventDefault).not.toHaveBeenCalled();
		expect(onNavigate).not.toHaveBeenCalled();
	});
});
