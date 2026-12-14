import getMessage from "@/constants/messages";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { VendorError } from "./errors";

// SHIELD: third-party vendor oversight — what its routes share. The route
// wrapper has already checked the permission; these resolve the caller's own
// environment (never a parameter or body field) and map refusals to answers.

export const NO_STORE = { "Cache-Control": "no-store" };

/** The caller's environment for a read, or the answer to send when there is none. */
export async function readTenant(request: Request): Promise<[Response, null] | [null, string]> {
	const [err, tenantId] = await resolveCollectorTenant(request);
	if (err || !tenantId) return [Response.json({ err: err || getMessage().DATABASE_CONFIG_NOT_FOUND }, { status: err === "Unauthorized" ? 401 : 403 }), null];
	return [null, tenantId];
}

/** Whether to offer the forms. Every change checks the permission itself. */
export async function canManageVendors(request: Request): Promise<boolean> {
	const principal = await currentPrincipal(request);
	return !!principal && allows(principal.permissions, "inventory.manage");
}

export function vendorError(err: unknown, what: string): Response {
	if (err instanceof VendorError) return Response.json({ err: err.message, ...(err.field ? { field: err.field } : {}) }, { status: err.status, headers: NO_STORE });
	consoleLog(`${what}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500, headers: NO_STORE });
}
