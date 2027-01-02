import { describe, expect, it, vi } from "vitest";
import { showToast, subscribeToasts, type ToastMessage } from "./toast";

describe("toast", () => {
	it("delivers monotonic toast messages with default info and explicit types", () => {
		const received: ToastMessage[] = [];
		const unsubscribe = subscribeToasts((toast) => received.push(toast));

		try {
			showToast("Link copied");
			showToast("Analysis complete", "success");
			showToast("Connection lost", "error");

			expect(received).toHaveLength(3);
			expect(received[0]).toMatchObject({ text: "Link copied", type: "info" });
			expect(received[1]).toMatchObject({ text: "Analysis complete", type: "success" });
			expect(received[2]).toMatchObject({ text: "Connection lost", type: "error" });
			expect(received[1].id).toBe(received[0].id + 1);
			expect(received[2].id).toBe(received[1].id + 1);
		} finally {
			unsubscribe();
		}
	});

	it("fans out to multiple subscribers and cleans up on unsubscribe without affecting others", () => {
		const listenerA = vi.fn();
		const listenerB = vi.fn();

		const unsubA = subscribeToasts(listenerA);
		const unsubB = subscribeToasts(listenerB);

		try {
			showToast("First", "info");
			expect(listenerA).toHaveBeenCalledTimes(1);
			expect(listenerB).toHaveBeenCalledTimes(1);

			unsubA();
			// Calling unsubscribe twice is a safe no-op
			unsubA();

			showToast("Second", "success");
			expect(listenerA).toHaveBeenCalledTimes(1);
			expect(listenerB).toHaveBeenCalledTimes(2);
			expect(listenerB).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Second", type: "success" }));
		} finally {
			unsubA();
			unsubB();
		}
	});

	it("is a safe no-op when showToast is called with zero active subscribers", () => {
		expect(() => showToast("Nobody listening", "error")).not.toThrow();
	});
});
