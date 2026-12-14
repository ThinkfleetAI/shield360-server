import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { routeContext } from "@/lib/platform/data-gateway/route-context";
import { EXPORT_FORMATS, lineageCsv, lineageJson, type ExportFormat } from "@/lib/platform/data-lineage/export";
import { getLineage } from "@/lib/platform/data-lineage/sources";
import { LINEAGE_LIMITS, parseLineageFilters, parseLineageWindow } from "@/lib/platform/data-lineage/types";

export const dynamic = "force-dynamic";

// SHIELD: data lineage — export.
//
// GET /api/data-gateway/lineage/export?format=csv|json&(the lineage filters)
//
// Every flow the filters match (up to LINEAGE_LIMITS.exportFlows), as CSV or
// JSON evidence. Recorded in the audit log with the window, the filters and
// the number of flows.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const format = (params.get("format") || "csv") as ExportFormat;
	if (!EXPORT_FORMATS.includes(format)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const window = parseLineageWindow(params);
	if (!window.ok) return Response.json({ err: m.DATA_LINEAGE_INVALID_WINDOW }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const filters = parseLineageFilters(params);
	const report = await getLineage(ctx.tenantId, window.window, filters, LINEAGE_LIMITS.exportFlows);
	const now = new Date();
	await recordAuditEvent({
		action: "data_lineage.export",
		category: "access",
		targetType: "data_lineage",
		targetId: ctx.tenantId,
		metadata: { tenantId: ctx.tenantId, format, from: report.window.start, to: report.window.end, flows: report.flows.length, ...filters },
	});
	const day = (iso: string) => iso.slice(0, 10);
	const name = `shield360-data-lineage_${day(report.window.start)}_${day(report.window.end)}.${format}`;
	return new Response(format === "csv" ? lineageCsv(report) : lineageJson(report, now), {
		headers: {
			"Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
			"Content-Disposition": `attachment; filename="${name}"`,
			"Cache-Control": "no-store",
		},
	});
}

export const GET = withRouteAccess("compliance.dataprotection.export", GETHandler, { requireDbConfig: true });
