import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readEngineeringCosts } from "@/lib/platform/cost/entity-cost";
import { ENGINEERING_COST_KINDS } from "@/lib/platform/cost/entity-cost-shared";
import { parseCostRequest } from "@/lib/platform/cost/request";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: cost behind everything — Engineering's entity costs.
//
// GET /api/telemetry/cost?kind=service|endpoint|host|workload|trace|model
//     &id=<id>&id=… (one list page, at most 200)
//     &range=15m|1h|6h|24h|7d  or  &from=<iso>&to=<iso>  (a trace's panel)
//     &service=<app>            (endpoint: the service the routes are)
//
// Each id's estimated cost in the caller's own environment, with its parts
// (model usage, compute, a share of compute) and the window: the figures
// Costs → Apps and Costs → Compute show, cut to these entities. Engineering's
// entities only: a person's or a team's spend is Finance's and is not a kind
// here. The path is Observability's (lib/modules/routes.ts), so the module
// and workspace gate in withRouteAccess refuses a caller outside Engineering.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const parsed = parseCostRequest(request.url, ENGINEERING_COST_KINDS);
	if (!parsed || (parsed.kind === "endpoint") !== (parsed.service !== null)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) return Response.json({ err: tenantErr || m.UNAUTHORIZED_USER }, { status: tenantErr === "Unauthorized" ? 401 : 403, headers: NO_STORE });
	try {
		const data = await readEngineeringCosts(tenantId, { kind: parsed.kind, ids: parsed.ids, window: parsed.window, service: parsed.service ?? undefined });
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Entity cost failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.ENTITY_COST_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
