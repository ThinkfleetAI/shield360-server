import getMessage from "@/constants/messages";
import { parseJsonBody } from "@/utils/request-json";
import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { buildInjectionEventsCsv, parseInjectionFilters } from "@/lib/platform/compliance/injection-events";

export const dynamic = "force-dynamic";

// POST /api/compliance/injection-events/export
//
// SHIELD: every detection the Prompt injection report matches, as CSV evidence.

async function POSTHandler(request: Request) {
	const parsed = await parseJsonBody(request.clone(), getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	if (!parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
		return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	}
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		const csv = await buildInjectionEventsCsv(context.tenantId!, window, parseInjectionFilters(context.body));
		const day = (d: Date) => d.toISOString().slice(0, 10);
		return new Response(csv, {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="shield360-prompt-injection_${day(window.start)}_${day(window.end)}.csv"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"compliance.prompt-injection.export",
	withRouteAccess("compliance.injection.export", POSTHandler, { requireDbConfig: true }),
	reportScope
);
