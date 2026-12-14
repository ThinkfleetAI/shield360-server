import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { cloudRangeOf, cloudRangeWindow, cloudSpend, cloudTrend } from "@/lib/platform/spend/cloud-read";

export const dynamic = "force-dynamic";

// POST /api/costs/cloud — what the clouds billed, by provider, service,
// project and day, with the share that is AI services; and the bill's trend.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	// SHIELD: Cloud has its own range (30, 90, 180 or 365 days): billing is
	// daily, so the hour-level presets the rest of the app uses mean nothing
	// here. The breakdowns and the chart both follow it. A body with a
	// timeLimit and no range still works as before.
	const body = (context.body || {}) as { rangeDays?: unknown };
	const rangeDays = cloudRangeOf(body.rangeDays);
	let window: { start: Date; end: Date };
	if (body.rangeDays !== undefined) {
		window = cloudRangeWindow(rangeDays);
	} else {
		const [rangeErr, parsed] = parseWindow(context.body);
		if (rangeErr || !parsed) return Response.json({ err: rangeErr }, { status: 400 });
		window = parsed;
	}
	try {
		const [spend, trend] = await Promise.all([cloudSpend(context.tenantId!, window), cloudTrend(context.tenantId!, new Date(), rangeDays)]);
		return Response.json({ data: { ...spend, trend } });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
