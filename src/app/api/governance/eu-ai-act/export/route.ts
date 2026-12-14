import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { parseControlsQuery } from "@/lib/platform/governance/controls";
import { getEuOverview } from "@/lib/platform/governance/eu-ai-act";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: EU AI Act — GET /api/governance/eu-ai-act/export?period=
//   The statement as JSON for an auditor: every Article with its status,
//   checks, attestation and applicability (recorded or derived), the
//   coverage summary, the organisation's roles, the source of the text and
//   the disclaimer. Recorded as data access.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [queryErr, query] = parseControlsQuery(new URL(request.url).searchParams);
	if (queryErr || !query) return Response.json({ err: queryErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const { statement } = await getEuOverview(tenantId, query.period);
		const body = { ...statement, environment: { databaseConfigId: tenantId }, period: query.period };
		return new Response(JSON.stringify(body, null, 2), {
			headers: {
				"Cache-Control": "no-store",
				"Content-Disposition": `attachment; filename="shield360-eu-ai-act_${query.period}_${statement.generatedAt.slice(0, 10)}.json"`,
				"Content-Type": "application/json; charset=utf-8",
			},
		});
	} catch (err) {
		consoleLog(`EU AI Act export failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withAccessLog("governance.eu_ai_act.export", withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
