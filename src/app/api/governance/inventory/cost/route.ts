import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readAiAssetCosts } from "@/lib/platform/cost/entity-cost";
import { COMPLIANCE_COST_KINDS } from "@/lib/platform/cost/entity-cost-shared";
import { parseCostRequest } from "@/lib/platform/cost/request";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: cost behind everything — Compliance's AI inventory.
//
// GET /api/governance/inventory/cost?kind=ai_asset&id=app:<service>&id=model:<name>…&days=1|7|30
//
// Each application's, agent's and model's priced model usage over the last
// days (30 by default) in the caller's own environment: the rows the total
// AI cost is made of, cut to these assets. Always an estimate. Compliance's
// (lib/modules/routes.ts) with inventory.read.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const url = new URL(request.url);
	if (!url.searchParams.has("days")) url.searchParams.set("days", "30");
	const parsed = parseCostRequest(url.toString(), COMPLIANCE_COST_KINDS);
	if (!parsed || !parsed.window.range) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403, headers: NO_STORE });
	try {
		return Response.json({ data: await readAiAssetCosts(tenantId, parsed.ids, parsed.window) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`AI asset cost failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.ENTITY_COST_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
