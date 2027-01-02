import { showToast } from "./toast";

function hasNativeClipboard(): boolean {
	return typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function";
}

function hasLegacyClipboard(): boolean {
	return (
		typeof document !== "undefined" &&
		typeof document.createElement === "function" &&
		Boolean(document.body) &&
		typeof document.execCommand === "function"
	);
}

function copyWithExecCommand(text: string): boolean {
	if (!hasLegacyClipboard()) return false;

	const activeElement = document.activeElement;
	const selection = typeof document.getSelection === "function" ? document.getSelection() : null;
	const savedRanges: Range[] = [];
	if (selection) {
		for (let i = 0; i < selection.rangeCount; i++) {
			const range = selection.getRangeAt(i);
			savedRanges.push(typeof range.cloneRange === "function" ? range.cloneRange() : range);
		}
	}

	const textarea = document.createElement("textarea");
	textarea.value = text;
	textarea.readOnly = true;
	if (typeof textarea.setAttribute === "function") {
		textarea.setAttribute("readonly", "");
		textarea.setAttribute("aria-hidden", "true");
	}
	textarea.tabIndex = -1;
	textarea.style.position = "fixed";
	textarea.style.top = "0";
	textarea.style.left = "-9999px";
	textarea.style.opacity = "0";
	textarea.style.pointerEvents = "none";

	let appended = false;
	try {
		document.body.appendChild(textarea);
		appended = true;
		if (typeof textarea.focus === "function") {
			textarea.focus({ preventScroll: true });
		}
		textarea.select();
		if (typeof textarea.setSelectionRange === "function") {
			textarea.setSelectionRange(0, text.length);
		}
		return Boolean(document.execCommand("copy"));
	} catch {
		return false;
	} finally {
		if (appended) {
			if (textarea.parentNode && typeof textarea.parentNode.removeChild === "function") {
				textarea.parentNode.removeChild(textarea);
			} else if (typeof textarea.remove === "function") {
				textarea.remove();
			} else if (typeof document.body.removeChild === "function") {
				document.body.removeChild(textarea);
			}
		}
		if (selection) {
			try {
				selection.removeAllRanges();
				for (const range of savedRanges) {
					selection.addRange(range);
				}
			} catch {
				// selection range detached
			}
		}
		if (
			activeElement &&
			activeElement !== textarea &&
			activeElement !== document.body &&
			typeof (activeElement as HTMLElement).focus === "function"
		) {
			try {
				(activeElement as HTMLElement).focus({ preventScroll: true });
			} catch {
				// activeElement detached
			}
		}
	}
}

export async function copyToClipboard(text: string): Promise<boolean> {
	if (hasNativeClipboard()) {
		try {
			await navigator.clipboard.writeText(text);
			return true;
		} catch {
			return copyWithExecCommand(text);
		}
	}
	return copyWithExecCommand(text);
}

export async function copyWithToast(
	text: string,
	successMessage: string,
	errorMessage = "Could not copy to clipboard",
): Promise<boolean> {
	const copied = await copyToClipboard(text);
	if (copied) {
		showToast(successMessage, "success");
		return true;
	}
	const unsupported = !hasNativeClipboard() && !hasLegacyClipboard();
	showToast(unsupported ? "Clipboard unavailable in this browser" : errorMessage, "error");
	return false;
}
