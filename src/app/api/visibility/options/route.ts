import { withRouteAccess } from "@/lib/access/route-access";
import { getVisibilityOptions, parseWindow } from "@/lib/platform/collector/queries";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";

export const dynamic = "force-dynamic";

// POST /api/visibility/options — the people and computers seen in the window,
// which the Visibility filters are chosen from.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		return Response.json({ data: [await getVisibilityOptions(window, context.tenantId!)] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
