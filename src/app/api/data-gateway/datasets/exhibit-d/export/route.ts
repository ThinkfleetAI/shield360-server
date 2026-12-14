import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { routeContext } from "@/lib/platform/data-gateway/route-context";
import { lineParam } from "@/lib/platform/datasets/naic";
import { NAIC_EXPORT_FORMATS, exhibitDCsv, exhibitDFileName, exhibitDJson, type NaicExportFormat } from "@/lib/platform/datasets/naic-export";
import { readExhibitD } from "@/lib/platform/datasets/naic-store";

export const dynamic = "force-dynamic";

// SHIELD: NAIC Exhibit D — export the grid.
//
// GET /api/data-gateway/datasets/exhibit-d/export?format=csv|json&line=<line of business>
//
// The Exhibit D grid in the Supplement's columns. Needs the data protection
// export permission; recorded in the audit log with the format, the line of
// business and the number of rows answered.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const format = (params.get("format") || "csv") as NaicExportFormat;
	if (!NAIC_EXPORT_FORMATS.includes(format)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const line = lineParam(params);
	if (line === undefined) return Response.json({ err: m.NAIC_DATA_LINE_INVALID }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const now = new Date();
	const grid = await readExhibitD(ctx.tenantId, line, now);
	await recordAuditEvent({
		action: "dataset.exhibit_d.export",
		category: "access",
		targetType: "dataset",
		targetId: ctx.tenantId,
		metadata: { tenantId: ctx.tenantId, format, line: line ?? "", rows: grid.rows.filter((r) => r.used).length, systems: grid.systems.length },
	});
	return new Response(format === "csv" ? exhibitDCsv(grid) : exhibitDJson(grid), {
		headers: {
			"Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
			"Content-Disposition": `attachment; filename="${exhibitDFileName(format, line, now)}"`,
			"Cache-Control": "no-store",
		},
	});
}

export const GET = withRouteAccess("compliance.dataprotection.export", GETHandler, { requireDbConfig: true });
