import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { traceCost } from "@/lib/platform/cost-of-code/trace-cost";
import { isSpanId, isTraceId } from "@/lib/workspaces/detail-summaries";

export const dynamic = "force-dynamic";

// SHIELD: workspace detail drawers — GET /api/costs/code/trace?traceId=&spanId=:
// one "Cost of code" example as Finance's panel shows it: where the trace ran
// and what its model calls cost (lib/platform/cost-of-code/trace-cost.ts),
// never what was sent or answered. The trace page itself is Engineering's.
// The tenant is the caller's own database config, never one in the query.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const traceId = params.get("traceId") || "";
	const spanId = params.get("spanId") || "";
	if (!isTraceId(traceId) || (spanId && !isSpanId(spanId))) return Response.json({ err: m.WORKSPACE_DETAIL_BAD_TRACE }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const cost = await traceCost(tenantId, traceId.toLowerCase(), spanId.toLowerCase(), request.signal);
		if (!cost) return Response.json({ err: m.WORKSPACE_DETAIL_TRACE_MISSING }, { status: 404 });
		return Response.json({ data: cost }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const GET = withRouteAccess("costs.read", GETHandler, { requireDbConfig: true });
