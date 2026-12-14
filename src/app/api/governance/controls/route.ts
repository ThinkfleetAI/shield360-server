import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getControlsReport, parseControlsQuery } from "@/lib/platform/governance/controls";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/controls?framework=&period=
//
// Each framework control's status in the caller's own environment, backed by
// evidence the platform observes: every framework's counts, and the selected
// framework's controls with their checks. The environment comes from the
// session, never from the query. Evidence, not a legal determination.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [queryErr, query] = parseControlsQuery(new URL(request.url).searchParams);
	if (queryErr || !query) return Response.json({ err: queryErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const report = await getControlsReport(tenantId, query);
		// SHIELD: Statement of Applicability — whether to offer the edit form; the change checks the permission itself.
		const principal = await currentPrincipal(request);
		const canManageSoa = !!principal && allows(principal.permissions, "compliance.soa.manage");
		return Response.json({ data: { ...report, canManageSoa } });
	} catch (err) {
		consoleLog(`Control status could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
