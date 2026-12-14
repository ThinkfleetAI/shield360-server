import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { exportAccess, parseAccessQuery } from "@/lib/platform/data-gateway/access-log";
import { routeContext } from "@/lib/platform/data-gateway/route-context";

export const dynamic = "force-dynamic";

// SHIELD: agent data gateway — the access log as evidence.
//
// GET /api/data-gateway/access/export?format=csv|json&agent=&table=&outcome=&from=&to=
//
// Needs data_gateway.read and the data-protection export permission. The
// filtered log, newest first, at most ACCESS_EXPORT_MAX records (the answer
// says when it was cut short): names and counts only, never a value. Every
// export is in the audit log with its filters and how many records it held.

async function GETHandler(request: Request) {
	const query = parseAccessQuery(new URL(request.url).searchParams);
	if (!query) return Response.json({ err: getMessage().DATA_GATEWAY_ACCESS_FILTER_INVALID }, { status: 400 });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const out = await exportAccess(ctx.tenantId, query.filters, query.format);
	const { filters } = query;
	await recordAuditEvent({
		action: "data_gateway.access.export",
		category: "access",
		targetType: "database_config",
		targetId: ctx.tenantId,
		metadata: {
			tenantId: ctx.tenantId,
			format: query.format,
			agentId: filters.agentId,
			table: filters.table,
			outcomeFilter: filters.outcome,
			from: filters.from?.toISOString(),
			to: filters.to?.toISOString(),
			records: out.count,
			truncated: out.truncated,
		},
	});
	return new Response(out.body, {
		headers: {
			"Content-Type": out.contentType,
			"Content-Disposition": `attachment; filename="${out.filename}"`,
			"Cache-Control": "no-store",
			"X-Shield360-Truncated": String(out.truncated),
		},
	});
}

// Both permissions: reading the log, and exporting data-protection evidence.
export const GET = withRouteAccess("data_gateway.read", withRouteAccess("compliance.dataprotection.export", GETHandler, { requireDbConfig: true }));
