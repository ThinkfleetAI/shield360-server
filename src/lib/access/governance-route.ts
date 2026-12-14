/**
 * Governance report protection and access logging.
 *
 * A span's governance report and its exported passport describe a request's
 * contents, so both need the permission to view a request's contents
 * (traces.read). A monitoring provider's staff do not hold it, and the
 * provider request guard refuses every export path besides.
 */
import { withActionAccess } from "@/lib/access/action-access";
import { withAccessLog } from "@/lib/audit/route";

export type GovernanceAction = "read" | "export";

export const GOVERNANCE_ACCESS_KEYS: Record<GovernanceAction, string> = {
	read: "traces.read",
	export: "traces.read",
};

type RouteHandler = (request: any, context: any) => Promise<Response> | Response;

export function withGovernanceAccess<THandler>(action: GovernanceAction, handler: THandler): THandler {
	return withActionAccess(GOVERNANCE_ACCESS_KEYS[action], "read", handler);
}

/** Records who read a span's governance report or exported its passport. */
export function withGovernanceAudit<THandler>(handler: THandler): THandler {
	return withAccessLog("governance.span.read", handler as unknown as RouteHandler, (_body, context) => {
		const id = context?.params?.id;
		return { targetType: "span", targetId: typeof id === "string" ? id : undefined };
	}) as unknown as THandler;
}
