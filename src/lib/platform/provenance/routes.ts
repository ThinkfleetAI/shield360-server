import getMessage from "@/constants/messages";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";

// SHIELD: activity provenance — what every provenance route shares: the
// tenant is the session's current project database, or an API key's own; it
// is never taken from the request's parameters.

export async function provenanceTenant(request: Request): Promise<{ tenantId: string } | { response: Response }> {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return { response: Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 }) };
	}
	return { tenantId };
}

export function provenanceReadFailed(err: unknown): Response {
	consoleLog(`activity provenance read failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().PROVENANCE_LOAD_FAILED }, { status: 500 });
}

export function provenanceVerifyFailed(err: unknown): Response {
	consoleLog(`activity provenance verification failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: getMessage().PROVENANCE_VERIFY_FAILED }, { status: 500 });
}
