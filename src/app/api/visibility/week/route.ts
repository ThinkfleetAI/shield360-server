import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { subjectOf } from "@/lib/platform/collector/subject";
import { WEEK_MACHINE_LIMIT, getWeekActivity } from "@/lib/platform/collector/week";

export const dynamic = "force-dynamic";

// POST /api/visibility/week — each machine's week as a 7x24 grid in its own
// timezone: time in use, locked and away, and AI requests per hour. Busiest
// machines first; `limit` asks for more.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	const requested = Number((context.body as { limit?: unknown })?.limit);
	const limit = Number.isFinite(requested) && requested > 0 ? Math.min(500, Math.floor(requested)) : WEEK_MACHINE_LIMIT;

	try {
		const data = await getWeekActivity(window, context.tenantId!, subjectOf(context.body), limit);
		return Response.json({ data: [data] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
