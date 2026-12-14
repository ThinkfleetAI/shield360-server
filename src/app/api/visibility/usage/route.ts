import { withRouteAccess } from "@/lib/access/route-access";
import { timeZoneOf } from "@/lib/timezone";
import { getUsageOverTime, parseWindow } from "@/lib/platform/collector/queries";
import { subjectOf } from "@/lib/platform/collector/subject";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";

export const dynamic = "force-dynamic";

// POST /api/visibility/usage — AI responses per time bucket, split by tool.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		return Response.json({ data: await getUsageOverTime(window, context.tenantId!, subjectOf(context.body), timeZoneOf(context.body)) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
