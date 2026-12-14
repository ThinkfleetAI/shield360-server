import { withRouteAccess } from "@/lib/access/route-access";
import { getVisibilitySummary, parseWindow } from "@/lib/platform/collector/queries";
import { subjectOf } from "@/lib/platform/collector/subject";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";

export const dynamic = "force-dynamic";

// POST /api/visibility/summary — headline collector numbers for the window,
// each with the previous period beside it so the tiles can show a delta.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		const summary = await getVisibilitySummary(window, context.tenantId!, subjectOf(context.body));
		// StatCard reads data[0], as the other dashboard routes return it.
		return Response.json({ data: [summary] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
