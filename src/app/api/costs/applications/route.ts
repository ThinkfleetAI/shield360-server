import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { readApplicationCosts } from "@/lib/platform/spend/app-cost";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/costs/applications — cost per app for the Costs → Apps
// tab (lib/platform/spend/app-cost.ts): each instrumented app's priced usage
// this window and the one before, calls, tokens, top model and a daily
// series. The tenant is the caller's own database config, never one named in
// the body.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await readApplicationCosts(context.tenantId!, window) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
