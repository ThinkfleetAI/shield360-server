import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { timeZoneOf } from "@/lib/timezone";
import { parseWindow } from "@/lib/platform/collector/queries";
import {
	collectorReadError,
	collectorRequestContext,
} from "@/lib/platform/collector/read-context";
import { SpendScope, getSpendReport } from "@/lib/platform/collector/spend-report";
import { readAiCost, scopedAiCost } from "@/lib/platform/spend/ai-cost";

export const dynamic = "force-dynamic";

// POST /api/visibility/spend-report
//
// The Costs screen's report: totals, cost over time, breakdowns by person,
// machine, project, model and tool, unpriced usage and cost against output —
// all for one window, optionally narrowed to one person and/or one machine.

function scopeOf(body: unknown): SpendScope {
	const raw = (body || {}) as { userName?: unknown; hostName?: unknown };
	return {
		userName: typeof raw.userName === "string" && raw.userName ? raw.userName : undefined,
		hostName: typeof raw.hostName === "string" && raw.hostName ? raw.hostName : undefined,
	};
}

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		const scope = scopeOf(context.body);
		const report = await getSpendReport(window, context.tenantId!, scope, timeZoneOf(context.body));
		// SHIELD: the total AI cost for the whole project, as Home and Executive
		// compute it. For a person or a machine, their seats and charges (extra
		// usage included) and metered usage: vendor bills cannot be split so.
		const aiCost = scope.userName || scope.hostName ? scopedAiCost(report.totals) : await readAiCost(context.tenantId!, window, report.totals);
		return Response.json({ data: [{ ...report, aiCost }] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"visibility.spend-report.read",
	withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true }),
	reportScope
);
