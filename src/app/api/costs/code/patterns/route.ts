import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readCostPatterns } from "@/lib/platform/cost-of-code/patterns";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/costs/code/patterns — the costly code patterns the
// `shield360 scan` cost rules found, for Costs → Cost of code. Reads only;
// the tenant is the caller's own database config.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		return Response.json({ data: await readCostPatterns(tenantId) }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		consoleLog(`Cost patterns read failed: ${err instanceof Error ? err.message.slice(0, 300) : "error"}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("costs.read", GETHandler, { requireDbConfig: true });
