import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { readComputeCosts } from "@/lib/platform/compute-cost/read";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/costs/compute — what each Kubernetes app costs to run for
// Costs → Compute (lib/platform/compute-cost): pods charged for the larger of
// what they reserved and used, each cluster's Idle line, and right-sizing.
// The window is the filter's, clamped to its last seven days. The tenant is
// the caller's own database config, never one named in the body.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await readComputeCosts(context.tenantId!, window) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
