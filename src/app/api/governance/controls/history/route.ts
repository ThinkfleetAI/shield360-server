import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getControlsHistory, parseHistoryQuery } from "@/lib/platform/governance/controls";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/controls/history?framework=&from=&to=
//
// Each control's daily status in the caller's own environment over a range of
// UTC days (yyyy-mm-dd, both included, bounded in length and by the
// retention), with its summary for the range. A day with no snapshot is not
// recorded, never met. The environment comes from the session, never from the
// query. The same permission as the control status itself.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [queryErr, query] = parseHistoryQuery(new URL(request.url).searchParams);
	if (queryErr || !query) return Response.json({ err: queryErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		return Response.json({ data: await getControlsHistory(tenantId, query) });
	} catch (err) {
		consoleLog(`Control status history could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
