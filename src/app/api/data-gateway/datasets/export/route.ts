import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { routeContext } from "@/lib/platform/data-gateway/route-context";
import { EXPORT_FORMATS, datasetsCsv, datasetsJson, exportFileName, type ExportFormat } from "@/lib/platform/datasets/export";
import { listDatasets } from "@/lib/platform/datasets/store";
import { DATASET_LIMITS, filterDatasets, parseDatasetFilters } from "@/lib/platform/datasets/types";

export const dynamic = "force-dynamic";

// SHIELD: dataset registry — export.
//
// GET /api/data-gateway/datasets/export?format=csv|json&(the list filters)
//
// The current environment's datasets the filters match, as CSV or JSON.
// Needs the data protection export permission; recorded in the audit log with
// the format, the filters and the number of datasets.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const format = (params.get("format") || "csv") as ExportFormat;
	if (!EXPORT_FORMATS.includes(format)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const filters = parseDatasetFilters(params);
	const datasets = filterDatasets(await listDatasets(ctx.tenantId), filters).slice(0, DATASET_LIMITS.exportRows);
	const now = new Date();
	await recordAuditEvent({
		action: "dataset.export",
		category: "access",
		targetType: "dataset",
		targetId: ctx.tenantId,
		metadata: { tenantId: ctx.tenantId, format, datasets: datasets.length, status: filters.status ?? "", purpose: filters.purpose ?? "", system: filters.system ?? "", incomplete: !!filters.incomplete },
	});
	return new Response(format === "csv" ? datasetsCsv(datasets) : datasetsJson(datasets, filters, now), {
		headers: {
			"Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
			"Content-Disposition": `attachment; filename="${exportFileName(format, now)}"`,
			"Cache-Control": "no-store",
		},
	});
}

export const GET = withRouteAccess("compliance.dataprotection.export", GETHandler, { requireDbConfig: true });
