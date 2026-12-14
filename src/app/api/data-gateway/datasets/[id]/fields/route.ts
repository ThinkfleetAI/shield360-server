import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { datasetError } from "@/lib/platform/datasets/route";
import { IMPORT_MODES, importFields, listFields, replaceFields, type ImportMode } from "@/lib/platform/datasets/naic-store";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: NAIC Exhibit D — one dataset's data dictionary.
//
// GET  /api/data-gateway/datasets/:id/fields                 the fields
// PUT  /api/data-gateway/datasets/:id/fields { fields: [...] } replaces them
// POST /api/data-gateway/datasets/:id/fields { csv, mode: replace | merge }
//      imports a CSV with a header row; one bad row refuses the import
//
// Changes need the permission to manage the data dictionary and are audited
// with the dataset's id and the number of fields, never their names or
// descriptions. A dataset of another environment answers 404.

type Ctx = { params: { id: string } | Promise<{ id: string }> };
const idOf = async (context: Ctx) => (await context.params).id;

async function GETHandler(request: Request, context: Ctx) {
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { dataset, fields } = await listFields(ctx.tenantId, await idOf(context));
		return Response.json({ data: { fields, canManage: ctx.canManage && dataset.status !== "retired", canExport: ctx.canExport } }, { headers: NO_STORE });
	} catch (err) {
		return datasetError(err);
	}
}

async function PUTHandler(request: Request, context: Ctx) {
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { dataset, fields } = await replaceFields(ctx.tenantId, await idOf(context), ctx.userId, parsed.data);
		await recordAuditEvent({
			action: "dataset.dictionary.update",
			category: "change",
			targetType: "dataset",
			targetId: dataset.id,
			metadata: { tenantId: ctx.tenantId, datasetId: dataset.id, fields: fields.length, sensitive: fields.filter((f) => f.sensitive).length },
		});
		return Response.json({ data: { fields } }, { headers: NO_STORE });
	} catch (err) {
		return datasetError(err);
	}
}

async function POSTHandler(request: Request, context: Ctx) {
	const m = getMessage();
	const parsed = await parseJsonBody<{ csv?: unknown; mode?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const { csv, mode = "replace" } = parsed.data ?? {};
	if (typeof csv !== "string" || !IMPORT_MODES.includes(mode as ImportMode)) return Response.json({ err: m.NAIC_DATA_IMPORT_MODE_INVALID }, { status: 400, headers: NO_STORE });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { dataset, fields, imported } = await importFields(ctx.tenantId, await idOf(context), ctx.userId, csv, mode as ImportMode);
		await recordAuditEvent({
			action: "dataset.dictionary.import",
			category: "change",
			targetType: "dataset",
			targetId: dataset.id,
			metadata: { tenantId: ctx.tenantId, datasetId: dataset.id, mode: String(mode), imported, fields: fields.length },
		});
		return Response.json({ data: { fields, imported } }, { headers: NO_STORE });
	} catch (err) {
		return datasetError(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
export const PUT = withResolvedParams(withAudit(withRouteAccess("data_gateway.manage", PUTHandler, { requireDbConfig: true })));
export const POST = withResolvedParams(withAudit(withRouteAccess("data_gateway.manage", POSTHandler, { requireDbConfig: true })));
