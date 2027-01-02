import { ChevronLeftIcon } from "../common/Icons";

interface Props {
	label?: string;
	onClick: () => void;
}

export function DrawerBackButton({ label, onClick }: Props) {
	return (
		<button
			type="button"
			className="inline-flex min-h-[28px] max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium text-text-secondary transition-colors hover:bg-surface/70 hover:text-text-primary pointer-coarse:min-h-11"
			onClick={onClick}
		>
			<ChevronLeftIcon className="shrink-0" />
			<span className="truncate">{label ? `Back to ${label}` : "Back"}</span>
		</button>
	);
}
