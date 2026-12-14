import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { readCustomerCosts } from "@/lib/platform/end-customers/costs";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/costs/customers — cost per end customer for the Costs →
// Customers tab (lib/platform/end-customers/costs.ts): each tagged customer's
// priced usage, revenue and margin, the untagged bucket, and the check that
// the customers add up to the apps. The tenant is the caller's own database
// config, never one named in the body.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await readCustomerCosts(context.tenantId!, window) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
