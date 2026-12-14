import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { exportInbound, parseInboundQuery } from "@/lib/platform/inbound-agents/log";
import { NO_STORE, inboundRouteContext } from "@/lib/platform/inbound-agents/route-context";

export const dynamic = "force-dynamic";

// SHIELD: inbound agents — the inbound decision log as evidence.
//
// GET /api/inbound-agents/log/export?format=csv|json&status=&decision=&assurance=&operator=&agent=&from=&to=
//
// Needs agent_authorization.read and the evidence export permission. The
// filtered log, newest first, at most INBOUND_LIMITS.exportRecords records
// (the answer says when it was cut short): ids, names, codes and scopes only.
// Every export is in the audit log with its filters and how many records it held.

async function GETHandler(request: Request) {
	const query = parseInboundQuery(new URL(request.url).searchParams);
	if (!query) return Response.json({ err: getMessage().INBOUND_AGENTS_FILTER_INVALID }, { status: 400, headers: NO_STORE });
	const ctx = await inboundRouteContext(request);
	if (ctx.denied) return ctx.denied;
	const out = await exportInbound(ctx.tenantId, query.filters, query.format);
	const { filters } = query;
	await recordAuditEvent({
		action: "inbound_agents.decisions.export",
		category: "access",
		targetType: "database_config",
		targetId: ctx.tenantId,
		metadata: {
			tenantId: ctx.tenantId,
			format: query.format,
			status: filters.status,
			decision: filters.decision,
			assurance: filters.assurance,
			operatorId: filters.operatorId,
			agentId: filters.agentId,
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

// Both permissions: reading the log, and exporting compliance evidence.
export const GET = withRouteAccess("agent_authorization.read", withRouteAccess("compliance.evidence.export", GETHandler, { requireDbConfig: true }));
