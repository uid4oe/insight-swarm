import { useCallback, useEffect, useRef, useState } from "react";
import { copyToClipboard, copyWithToast } from "../lib/clipboard";

export interface CopyFeedback {
	copied: boolean;
	triggerCopy: (text: string, successMsg?: string, errorMsg?: string) => Promise<boolean>;
	reset: () => void;
}

export function useCopyFeedback(resetKey?: string, durationMs = 1500): CopyFeedback {
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const tokenRef = useRef(0);
	const mountedRef = useRef(true);
	const activeKeyRef = useRef<string | undefined>(resetKey);

	const clearTimer = useCallback(() => {
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);

	const reset = useCallback(() => {
		tokenRef.current += 1;
		clearTimer();
		setCopied(false);
	}, [clearTimer]);

	useEffect(() => {
		activeKeyRef.current = resetKey;
		mountedRef.current = true;
		tokenRef.current += 1;
		clearTimer();
		setCopied(false);

		return () => {
			mountedRef.current = false;
			tokenRef.current += 1;
			clearTimer();
		};
	}, [resetKey, clearTimer]);

	const triggerCopy = useCallback(
		async (text: string, successMsg?: string, errorMsg?: string): Promise<boolean> => {
			const capturedKey = activeKeyRef.current;
			const capturedToken = tokenRef.current;

			const ok = successMsg ? await copyWithToast(text, successMsg, errorMsg) : await copyToClipboard(text);

			if (!ok || !mountedRef.current || activeKeyRef.current !== capturedKey || tokenRef.current !== capturedToken) {
				return ok;
			}

			setCopied(true);
			clearTimer();
			timerRef.current = setTimeout(() => {
				timerRef.current = null;
				if (mountedRef.current && activeKeyRef.current === capturedKey && tokenRef.current === capturedToken) {
					setCopied(false);
				}
			}, durationMs);
			return true;
		},
		[clearTimer, durationMs],
	);

	return { copied, triggerCopy, reset };
}
