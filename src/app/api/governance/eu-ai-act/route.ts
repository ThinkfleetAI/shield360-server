import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { parseControlsQuery } from "@/lib/platform/governance/controls";
import { getEuOverview } from "@/lib/platform/governance/eu-ai-act";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: EU AI Act (Regulation (EU) 2024/1689).
//
// GET /api/governance/eu-ai-act?period=7d|30d|90d
//   Every Article of the pack with its status (met, attested, partial, gap,
//   no evidence, not applicable) as Compliance → Controls evaluates it, the
//   coverage summary, the organisation's roles, each AI system's
//   classification, and the incident, screening and literacy counts. The
//   caller's own database config; anything else in the query is ignored.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [queryErr, query] = parseControlsQuery(new URL(request.url).searchParams);
	if (queryErr || !query) return Response.json({ err: queryErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const overview = await getEuOverview(tenantId, query.period);
		const principal = await currentPrincipal(request);
		// Whether to offer the forms. Every change checks the permission itself.
		const canManage = !!principal && allows(principal.permissions, "compliance.soa.manage");
		const canManageIncidents = !!principal && allows(principal.permissions, "compliance.findings.manage");
		return Response.json({ data: { ...overview, canManage, canManageIncidents } });
	} catch (err) {
		consoleLog(`EU AI Act overview could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
