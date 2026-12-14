import getMessage from "@/constants/messages";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readSetupFacts } from "@/lib/platform/connect/setup-status";
import { callerCan } from "@/lib/platform/home/overview";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { withDbConfigAccess } from "@/lib/rbac/route";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/connect/setup — the facts behind the setup page's checklist,
// for the caller's current project and environment. There is no single
// permission for it: each fact is read only when the caller's role reaches that
// area's own routes (lib/platform/connect/setup-status.ts). The tenant is the
// caller's own, never one named in the request.

async function GETHandler(request: Request) {
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: getMessage().UNAUTHORIZED_USER }, { status: 401 });
	if (!principal.organisationId) return Response.json({ err: getMessage().NO_ORGANISATION_SELECTED }, { status: 403 });

	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json(
			{ err: tenantErr || getMessage().DATABASE_CONFIG_NOT_FOUND },
			{ status: tenantErr === "Unauthorized" ? 401 : 403 }
		);
	}

	const data = await readSetupFacts(tenantId, callerCan(principal.permissions));
	return Response.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
}

export const GET = withDbConfigAccess(GETHandler);
