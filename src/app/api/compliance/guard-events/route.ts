import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { timeZoneOf } from "@/lib/timezone";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { getGuardEventsReport, parseFilters } from "@/lib/platform/compliance/guard-events";

export const dynamic = "force-dynamic";

// POST /api/compliance/guard-events
//
// The Data protection report: what guards stopped or removed before it reached
// a model, for the caller's tenant, window and filters.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		const data = await getGuardEventsReport(
			context.tenantId!,
			window,
			parseFilters(context.body),
			timeZoneOf(context.body)
		);
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"compliance.data-protection.read",
	withRouteAccess("compliance.dataprotection.view", POSTHandler, { requireDbConfig: true }),
	reportScope
);
