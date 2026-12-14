import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { NO_STORE, dataGatewayError, routeContext } from "@/lib/platform/data-gateway/route-context";
import { deleteDictionaryTable, saveDictionaryTable } from "@/lib/platform/data-gateway/store";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: agent data gateway — one dictionary table.
//
// PUT    /api/data-gateway/dictionary   { id, description?, owner?, columns?: [{ name, dataClass?, confirmed?, description? }] }
// DELETE /api/data-gateway/dictionary?id=
//
// Tags only: a column can be classified, confirmed and described, never added
// (columns come from the source's own schema). Audited with the table and the
// names of the columns changed.

async function PUTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { table, changedColumns } = await saveDictionaryTable(ctx.tenantId, ctx.userId, parsed.data);
		await recordAuditEvent({
			action: "data_gateway.dictionary.update",
			category: "change",
			targetType: "data_dictionary_table",
			targetId: table.id,
			metadata: { tenantId: ctx.tenantId, table: table.tableName, changedColumns: changedColumns.slice(0, 50).join(",") },
		});
		return Response.json({ data: table }, { headers: NO_STORE });
	} catch (error) {
		return dataGatewayError(error);
	}
}

async function DELETEHandler(request: Request) {
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const id = (new URL(request.url).searchParams.get("id") || "").slice(0, 64);
	if (!id) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const tableName = await deleteDictionaryTable(ctx.tenantId, id);
	if (!tableName) return Response.json({ err: getMessage().DATA_GATEWAY_NOT_FOUND }, { status: 404 });
	await recordAuditEvent({
		action: "data_gateway.dictionary.delete",
		category: "change",
		targetType: "data_dictionary_table",
		targetId: id,
		metadata: { tenantId: ctx.tenantId, table: tableName },
	});
	return Response.json({ data: { id } }, { headers: NO_STORE });
}

export const PUT = withRouteAccess("data_gateway.manage", PUTHandler, { requireDbConfig: true });
export const DELETE = withRouteAccess("data_gateway.manage", DELETEHandler, { requireDbConfig: true });
