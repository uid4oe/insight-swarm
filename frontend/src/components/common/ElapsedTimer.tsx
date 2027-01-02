import { memo, useEffect, useState } from "react";
import { formatClockMs } from "../../lib/format";

interface Props {
	startedAt: string | null;
	className?: string;
}

function formatElapsed(startedAt: string | null): string {
	if (!startedAt) return "0:00";
	const startMs = Date.parse(startedAt);
	if (Number.isNaN(startMs)) return "0:00";
	return formatClockMs(Math.max(0, Date.now() - startMs));
}

export const ElapsedTimer = memo(function ElapsedTimer({ startedAt, className = "font-mono tabular-nums" }: Props) {
	const [elapsed, setElapsed] = useState(() => formatElapsed(startedAt));

	useEffect(() => {
		const startMs = startedAt ? Date.parse(startedAt) : Number.NaN;
		if (Number.isNaN(startMs)) {
			setElapsed("0:00");
			return;
		}
		const tick = () => {
			setElapsed(formatClockMs(Math.max(0, Date.now() - startMs)));
		};
		tick();
		const id = setInterval(tick, 1000);
		return () => clearInterval(id);
	}, [startedAt]);

	return <span className={className}>{elapsed}</span>;
});
