import getMessage from "@/constants/messages";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { AlertError, alertScope, type AlertScope } from "@/lib/alerts/scope";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import type { EngCaller } from "@/lib/command/engineering/read";

// SHIELD: Engineering command center — what both routes do before reading:
// place the caller (their organization, and the project and environment the
// session is in, AlertScope: never an id from the request) and work out what
// their role and plan reach. The route's permission and the Observability
// module (with the person's workspaces) have already been checked by
// withRouteAccess; each section is checked again in read.ts.

export const ENG_HEADERS = { "Cache-Control": "private, no-store" } as const;

export const engRefusal = (status: number, err: string) => Response.json({ err }, { status, headers: ENG_HEADERS });

/** Whether the organization holds the Developer module (repositories and costly code); always where modules are not sold. */
async function holdsDeveloper(organisationId: string): Promise<boolean> {
	const { modulesEnforced, holdsModule } = await import("@/lib/modules/entitlements");
	if (!modulesEnforced()) return true;
	return holdsModule(organisationId, "developer", "allow");
}

export async function engineeringCaller(request: Request): Promise<[Response, null] | [null, EngCaller]> {
	const m = getMessage();
	let scope: AlertScope;
	try {
		scope = await alertScope(request);
	} catch (err) {
		if (err instanceof AlertError) return [engRefusal(err.status, err.message), null];
		consoleLog(`Engineering command center: scope failed (${err instanceof Error ? err.name : "error"})`);
		return [engRefusal(500, m.ENG_CC_ERROR_LOAD_FAILED), null];
	}
	const principal = await currentPrincipal(request);
	if (!principal || principal.organisationId !== scope.organisationId) return [engRefusal(403, m.PROJECT_ACCESS_REQUIRED), null];
	const developer = await holdsDeveloper(scope.organisationId).catch(() => false);
	return [null, { scope, permissions: principal.permissions ?? new Set<string>(), environment: getRequestEnvironment(request) || "production", developer }];
}
