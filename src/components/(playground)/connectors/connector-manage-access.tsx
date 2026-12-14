"use client";

import { cloneElement, createContext, isValidElement, useContext, type ReactElement, type ReactNode } from "react";
import getMessage from "@/constants/messages";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";

// SHIELD: connector permissions — the server refuses connector changes to a
// role without Manage connectors (lib/access/connector-route.ts). The page is
// told whether the caller may manage (GET /api/connectors `canManage`) and
// disables each change with a tooltip saying why, instead of failing after a
// click. Presentation only: the server decides regardless.

const ConnectorManageContext = createContext(true);

/** Whether the caller may add, change, test, remove and bind connectors. */
export const ConnectorManageProvider = ConnectorManageContext.Provider;

export function useCanManageConnectors(): boolean {
	return useContext(ConnectorManageContext);
}

/**
 * Wraps one connector change (a button or a binding select). Disabled, with a
 * tooltip, when the caller's role may not manage connectors; otherwise as in
 * the read-only demo. The wrapper carries the tooltip because a disabled
 * button raises no pointer events of its own.
 */
export function ConnectorManageAction({ children }: { children: ReactNode }) {
	const allowed = useCanManageConnectors();
	if (allowed) return <DemoReadOnly>{children}</DemoReadOnly>;
	if (!isValidElement(children)) return <>{children}</>;
	const hint = getMessage().CONNECTOR_MANAGE_DENIED_HINT;
	return (
		<span title={hint} className="inline-flex w-fit cursor-not-allowed" data-testid="connector-manage-locked">
			{cloneElement(children as ReactElement<Record<string, unknown>>, { disabled: true, "aria-disabled": true, title: hint })}
		</span>
	);
}
