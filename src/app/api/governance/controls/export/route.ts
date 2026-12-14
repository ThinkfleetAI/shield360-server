import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { CONTROLS_EXPORT_FORMATS, controlsCsv, getControlsExport, parseControlsQuery, parseHistoryRange } from "@/lib/platform/governance/controls";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/controls/export?format=json|csv&framework=&period=&from=&to=
//
// The control status as evidence for an auditor: every framework (or the one
// asked for) in full, with each check's reason, counts, period and evidence
// links, and when it was generated, with each control's Statement of
// Applicability entry on an attestable framework. JSON in full, or CSV with one
// row per control. Recorded as data access.
//
// SHIELD: control status history — each control's daily status over `from`
// to `to` (yyyy-mm-dd, UTC, both or neither; bounded), or the period's days
// ending with the last full day.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const format = (params.get("format") || "json").toLowerCase();
	if (!(CONTROLS_EXPORT_FORMATS as readonly string[]).includes(format)) return Response.json({ err: m.CONTROLS_INVALID_PARAM("format") }, { status: 400 });
	const [queryErr, query] = parseControlsQuery(params);
	if (queryErr || !query) return Response.json({ err: queryErr }, { status: 400 });
	const [rangeErr, range] = parseHistoryRange(params, query.period);
	if (rangeErr || !range) return Response.json({ err: rangeErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const report = await getControlsExport(tenantId, query, new Date(), range);
		const day = report.generatedAt.slice(0, 10);
		const scope = query.framework ? `${query.framework}_` : "";
		const disposition = `attachment; filename="shield360-controls_${scope}${query.period}_${day}.${format}"`;
		// SHIELD: Statement of Applicability — CSV, one row per control.
		if (format === "csv") {
			return new Response(controlsCsv(report), {
				headers: { "Cache-Control": "no-store", "Content-Disposition": disposition, "Content-Type": "text/csv; charset=utf-8" },
			});
		}
		return new Response(JSON.stringify(report, null, 2), {
			headers: {
				"Cache-Control": "no-store",
				"Content-Disposition": disposition,
				"Content-Type": "application/json; charset=utf-8",
			},
		});
	} catch (err) {
		consoleLog(`Control status export failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withAccessLog(
	"governance.controls.export",
	withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true })
);
