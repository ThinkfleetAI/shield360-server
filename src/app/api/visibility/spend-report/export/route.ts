import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { timeZoneOf } from "@/lib/timezone";
import { parseWindow } from "@/lib/platform/collector/queries";
import {
	collectorReadError,
	collectorRequestContext,
} from "@/lib/platform/collector/read-context";
import {
	EXPORT_DATASETS,
	ExportDataset,
	buildSpendCsv,
} from "@/lib/platform/collector/spend-export";

export const dynamic = "force-dynamic";

// POST /api/visibility/spend-report/export
//
// One dataset of the Costs report as CSV — the raw usage records by default —
// for the same window and scope as the screen.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	const raw = (context.body || {}) as { userName?: unknown; hostName?: unknown; dataset?: unknown };
	const dataset: ExportDataset =
		EXPORT_DATASETS.find((candidate) => candidate === raw.dataset) ?? "usage";
	const scope = {
		userName: typeof raw.userName === "string" && raw.userName ? raw.userName : undefined,
		hostName: typeof raw.hostName === "string" && raw.hostName ? raw.hostName : undefined,
	};

	try {
		const csv = await buildSpendCsv(window, context.tenantId!, scope, dataset, timeZoneOf(context.body));
		const day = (d: Date) => d.toISOString().slice(0, 10);
		const filename = `shield360-ai-spend_${dataset}_${day(window.start)}_${day(window.end)}.csv`;
		return new Response(csv, {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="${filename}"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"visibility.spend-report.export",
	withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true }),
	reportScope
);
