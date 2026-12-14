import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { buildGuardEventsCsv, parseFilters } from "@/lib/platform/compliance/guard-events";

export const dynamic = "force-dynamic";

// POST /api/compliance/guard-events/export
//
// Every event the Data protection report matches, as CSV evidence.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		const csv = await buildGuardEventsCsv(context.tenantId!, window, parseFilters(context.body));
		const day = (d: Date) => d.toISOString().slice(0, 10);
		return new Response(csv, {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="shield360-data-protection_${day(window.start)}_${day(window.end)}.csv"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"compliance.data-protection.export",
	withRouteAccess("compliance.dataprotection.export", POSTHandler, { requireDbConfig: true }),
	reportScope
);
