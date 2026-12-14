import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { routeContext } from "@/lib/platform/data-gateway/route-context";
import { datasetError } from "@/lib/platform/datasets/route";
import { listFields } from "@/lib/platform/datasets/naic-store";
import { NAIC_EXPORT_FORMATS, dictionaryCsv, dictionaryFileName, dictionaryJson, type NaicExportFormat } from "@/lib/platform/datasets/naic-export";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: NAIC Exhibit D — export one dataset's data dictionary.
//
// GET /api/data-gateway/datasets/:id/fields/export?format=csv|json
//
// CSV in the columns an import reads back, or JSON. Needs the data protection
// export permission; recorded in the audit log with the format and the number
// of fields.

type Ctx = { params: { id: string } | Promise<{ id: string }> };

async function GETHandler(request: Request, context: Ctx) {
	const format = (new URL(request.url).searchParams.get("format") || "csv") as NaicExportFormat;
	if (!NAIC_EXPORT_FORMATS.includes(format)) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { dataset, fields } = await listFields(ctx.tenantId, (await context.params).id);
		const now = new Date();
		await recordAuditEvent({
			action: "dataset.dictionary.export",
			category: "access",
			targetType: "dataset",
			targetId: dataset.id,
			metadata: { tenantId: ctx.tenantId, datasetId: dataset.id, format, fields: fields.length },
		});
		return new Response(format === "csv" ? dictionaryCsv(fields) : dictionaryJson(dataset, fields, now), {
			headers: {
				"Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
				"Content-Disposition": `attachment; filename="${dictionaryFileName(format, dataset, now)}"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (err) {
		return datasetError(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.dataprotection.export", GETHandler, { requireDbConfig: true }));
