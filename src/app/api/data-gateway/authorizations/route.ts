import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { NO_STORE, dataGatewayError, routeContext } from "@/lib/platform/data-gateway/route-context";
import { deleteAuthorization, saveAuthorization } from "@/lib/platform/data-gateway/store";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: agent data gateway — authorization objects.
//
// POST   /api/data-gateway/authorizations   create, or update with { id }
// DELETE /api/data-gateway/authorizations?id=
//
// Anything an authorization does not allow is denied; secret data can never
// be allowed. Audited with what it allows (classes, tables, purposes), never
// the row filter's value.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const auth = await saveAuthorization(ctx.tenantId, ctx.userId, parsed.data);
		await recordAuditEvent({
			action: (parsed.data as { id?: unknown }).id ? "data_gateway.authorization.update" : "data_gateway.authorization.create",
			category: "change",
			targetType: "data_authorization",
			targetId: auth.id,
			metadata: {
				tenantId: ctx.tenantId,
				name: auth.name,
				agentId: auth.agentId,
				tables: auth.tables.join(","),
				purposes: auth.purposes.join(","),
				clearClasses: auth.clearClasses.join(","),
				maskedClasses: auth.maskedClasses.join(","),
				deniedFields: auth.deniedFields.length,
				rowFilter: auth.rowFilter ? `${auth.rowFilter.table}.${auth.rowFilter.column}` : "",
				maxRows: auth.maxRows,
				aggregateOnly: auth.aggregateOnly,
				enabled: auth.enabled,
			},
		});
		return Response.json({ data: auth }, { headers: NO_STORE });
	} catch (error) {
		return dataGatewayError(error);
	}
}

async function DELETEHandler(request: Request) {
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const id = (new URL(request.url).searchParams.get("id") || "").slice(0, 64);
	if (!id) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const name = await deleteAuthorization(ctx.tenantId, id);
	if (!name) return Response.json({ err: getMessage().DATA_GATEWAY_NOT_FOUND }, { status: 404 });
	await recordAuditEvent({
		action: "data_gateway.authorization.delete",
		category: "change",
		targetType: "data_authorization",
		targetId: id,
		metadata: { tenantId: ctx.tenantId, name },
	});
	return Response.json({ data: { id } }, { headers: NO_STORE });
}

export const POST = withRouteAccess("data_gateway.manage", POSTHandler, { requireDbConfig: true });
export const DELETE = withRouteAccess("data_gateway.manage", DELETEHandler, { requireDbConfig: true });
