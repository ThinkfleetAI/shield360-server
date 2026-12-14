import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { podsOf } from "@/lib/platform/compute-cost/peak";
import { readPeak } from "@/lib/platform/compute-cost/read";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/costs/compute/peak — "What runs at the peak" for one
// workload on Costs → Compute: its pods' highest-memory minutes and the
// requests running then, against what is usual for them. Reads only. The
// pods are names in the caller's own project database; the body cannot name
// another tenant.

async function POSTHandler(request: Request) {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.COMPUTE_COSTS_RATE_INVALID_JSON }, { status: 400 });
	}
	const pods = podsOf(body);
	if (!pods) return Response.json({ err: m.COMPUTE_COSTS_PEAK_INVALID }, { status: 400 });
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		return Response.json({ data: await readPeak(tenantId, window, pods) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
