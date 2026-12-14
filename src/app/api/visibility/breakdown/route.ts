import { withRouteAccess } from "@/lib/access/route-access";
import { getVisibilityBreakdown, parseWindow } from "@/lib/platform/collector/queries";
import { subjectOf } from "@/lib/platform/collector/subject";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";

export const dynamic = "force-dynamic";

// POST /api/visibility/breakdown — top models, projects, applications and AI
// services for the window.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		return Response.json({ data: await getVisibilityBreakdown(window, context.tenantId!, subjectOf(context.body)) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
