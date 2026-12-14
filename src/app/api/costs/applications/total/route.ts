import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { readAppTotalCosts } from "@/lib/platform/spend/app-total-cost";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/costs/applications/total — what each app costs to run,
// for Costs → Apps (lib/platform/spend/app-total-cost.ts): compute from the
// Compute ledger, AI spend from the AI ledger and the cloud bill's shared
// costs, tagged or allocated by compute share, reconciled to the bill. The
// tenant is the caller's own database config, never one named in the body.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await readAppTotalCosts(context.tenantId!, window) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
