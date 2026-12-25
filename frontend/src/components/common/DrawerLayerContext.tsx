import { createContext, type ReactNode, useMemo } from "react";

export interface DrawerLayerContextValue {
	isTopmost?: boolean;
	hideBackdrop?: boolean;
	restoreFocus?: boolean;
}

export const DrawerLayerContext = createContext<DrawerLayerContextValue>({});

export function DrawerLayerProvider({
	isTopmost,
	hideBackdrop,
	restoreFocus,
	children,
}: DrawerLayerContextValue & { children: ReactNode }) {
	const value = useMemo(() => ({ isTopmost, hideBackdrop, restoreFocus }), [isTopmost, hideBackdrop, restoreFocus]);
	return <DrawerLayerContext.Provider value={value}>{children}</DrawerLayerContext.Provider>;
}
