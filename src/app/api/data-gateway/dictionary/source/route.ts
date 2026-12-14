import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { NO_STORE, dataGatewayError, routeContext } from "@/lib/platform/data-gateway/route-context";
import { SourceReadError, describeSourceTables, listSourceTables } from "@/lib/platform/data-gateway/source";
import { importTables } from "@/lib/platform/data-gateway/store";
import { isIdentifier } from "@/lib/platform/data-gateway/types";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: agent data gateway — the connected database's own schema.
//
// GET  /api/data-gateway/dictionary/source            the tables that can be imported
// POST /api/data-gateway/dictionary/source { tables }  import them (columns, suggested classes)
//
// The only place the gateway reads the connected database's schema, and only
// when an administrator asks: through the environment's own data-source
// connection, read-only. Schema only (names and types), never rows.

async function GETHandler(request: Request) {
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		return Response.json({ data: await listSourceTables(ctx.tenantId) }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof SourceReadError) return Response.json({ err: getMessage().DATA_GATEWAY_SOURCE_FAILED }, { status: 502 });
		throw error;
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const raw = (parsed.data as { tables?: unknown }).tables;
	if (!Array.isArray(raw) || !raw.length || raw.length > 50 || !raw.every(isIdentifier)) {
		return Response.json({ err: m.DATA_GATEWAY_IMPORT_INVALID }, { status: 400 });
	}
	try {
		const described = await describeSourceTables(ctx.tenantId, raw as string[]);
		if (!described.length) return Response.json({ err: m.DATA_GATEWAY_NOT_FOUND }, { status: 404 });
		const tables = await importTables(ctx.tenantId, ctx.userId, described);
		await recordAuditEvent({
			action: "data_gateway.dictionary.import",
			category: "change",
			targetType: "data_dictionary_table",
			targetId: ctx.tenantId,
			metadata: { tenantId: ctx.tenantId, tables: tables.map((t) => t.tableName).join(","), columns: tables.reduce((n, t) => n + t.columns.length, 0) },
		});
		return Response.json({ data: tables }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof SourceReadError) return Response.json({ err: m.DATA_GATEWAY_SOURCE_FAILED }, { status: 502 });
		return dataGatewayError(error);
	}
}

export const GET = withRouteAccess("data_gateway.manage", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("data_gateway.manage", POSTHandler, { requireDbConfig: true });
