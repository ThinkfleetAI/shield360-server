import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { subjectOf } from "@/lib/platform/collector/subject";
import { getVisibilityWebsites } from "@/lib/platform/collector/websites";

export const dynamic = "force-dynamic";

// POST /api/visibility/websites — time on AI services and sites visited, for
// the window, optionally narrowed to one person and/or computer.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		const data = await getVisibilityWebsites(window, context.tenantId!, subjectOf(context.body));
		return Response.json({ data: [data] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
