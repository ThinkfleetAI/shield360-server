/**
 * SHIELD: external APIs — who is asking and where: the caller's organisation,
 * project and data source (alerts/scope.ts: the session's, never one named in
 * the request), and whether their role reads costs and sets prices. The
 * routes check observability.read / costs.read / costs.manage themselves;
 * these flags only decide what a read includes.
 */
import { alertScope, type AlertScope } from "@/lib/alerts/scope";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import type { ExternalApiCaller } from "./read";

/** The access keys the page's parts need. */
export const EXTERNAL_API_ACCESS = { read: "observability.read", costs: "costs.read", prices: "costs.manage" } as const;

export async function externalApiCaller(request: Request): Promise<{ scope: AlertScope; caller: ExternalApiCaller }> {
	const scope = await alertScope(request);
	const principal = await currentPrincipal(request);
	const permissions = principal?.permissions ?? new Set<string>();
	return {
		scope,
		caller: {
			databaseConfigId: scope.databaseConfigId,
			projectId: scope.projectId,
			canSeeCosts: allows(permissions, EXTERNAL_API_ACCESS.costs),
			canManagePrices: allows(permissions, EXTERNAL_API_ACCESS.prices) && !principal?.auditor,
		},
	};
}

/** A service name as the routes accept it: 1–200 characters, no control characters. */
export const SERVICE_NAME = /^[^\u0000-\u001f]{1,200}$/;
