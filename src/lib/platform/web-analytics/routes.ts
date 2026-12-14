import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { AlertScope } from "@/lib/alerts/scope";
import type { Scope } from "./sql";

// SHIELD: web analytics — what the console's read routes share. Each route
// is wrapped in withRouteAccess("observability.read") like the Browser tab's
// and reads only the caller's current project and environment (withAlertScope).

export const badRequest = (field?: string) => Response.json({ err: getMessage().MALFORMED_INPUTS, ...(field ? { field } : {}) }, { status: 400 });

export const scopeOf = (scope: AlertScope): Scope => ({ databaseConfigId: scope.databaseConfigId, projectId: scope.projectId });

/** Whether anything can arrive: the environment has a live browser key. */
export async function hasLiveBrowserKey(databaseConfigId: string): Promise<boolean> {
	try {
		return (await prisma.browserKey.count({ where: { databaseConfigId, revokedAt: null } })) > 0;
	} catch {
		return true;
	}
}

/** The runtime-protection view (Edge requests and RASP findings), as the live security views require. */
export const SECURITY_VIEW = "compliance.dataprotection.view";

export async function timelineAccessOf(request: Request): Promise<{ clientIps: boolean; security: boolean }> {
	try {
		const [{ allows, currentPrincipal }, { canSeeClientIps }] = await Promise.all([import("@/lib/rbac/permissions"), import("@/lib/platform/edge/block-address")]);
		const principal = await currentPrincipal(request);
		const security = !!principal && allows(principal.permissions, SECURITY_VIEW);
		return { clientIps: await canSeeClientIps(request), security };
	} catch {
		// Not knowing is not permission.
		return { clientIps: false, security: false };
	}
}
