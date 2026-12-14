import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { EMAIL_THREATS_TABLE } from "@/lib/platform/email-security/table-details";

export const dynamic = "force-dynamic";

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body && typeof context.body === "object" ? context.body : {}) as Record<string, unknown>;
	const tp = tenantPredicate(context.tenantId!);
	const clauses = [tp];

	if (typeof body.senderDomain === "string" && body.senderDomain) clauses.push(`sender_domain = '${esc(body.senderDomain)}'`);
	if (typeof body.threatType === "string" && body.threatType) clauses.push(`threat_type = '${esc(body.threatType)}'`);
	if (typeof body.severity === "string" && body.severity) clauses.push(`severity = '${esc(body.severity)}'`);
	if (typeof body.status === "string" && body.status) clauses.push(`status = '${esc(body.status)}'`);
	if (typeof body.since === "string" && body.since) clauses.push(`detected_at >= '${esc(body.since)}'`);

	const limit = Math.min(Math.max(Number(body.limit) || 100, 1), 1000);
	const offset = Math.max(Number(body.offset) || 0, 0);

	try {
		const query = `SELECT * FROM ${EMAIL_THREATS_TABLE} FINAL WHERE ${clauses.join(" AND ")} ORDER BY detected_at DESC LIMIT ${limit} OFFSET ${offset}`;
		const { data, err } = await dataCollector({ query }, "query", context.tenantId!);
		if (err) return Response.json({ err: "Query failed" }, { status: 500 });
		return Response.json({ data: Array.isArray(data) ? data : [] });
	} catch (err) {
		return collectorReadError(err);
	}
}

async function PATCHHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body && typeof context.body === "object" ? context.body : {}) as Record<string, unknown>;
	const threatId = body.threatId ? String(body.threatId) : "";
	const status = body.status ? String(body.status) : "";

	if (!threatId || !status) return Response.json({ err: "threatId and status are required" }, { status: 400 });
	const allowed = ["acknowledged", "false_positive", "resolved", "quarantined"];
	if (!allowed.includes(status)) return Response.json({ err: `status must be one of: ${allowed.join(", ")}` }, { status: 400 });

	try {
		const tp = tenantPredicate(context.tenantId!);
		const query = `ALTER TABLE ${EMAIL_THREATS_TABLE} UPDATE status = '${esc(status)}' WHERE ${tp} AND threat_id = '${esc(threatId)}'`;
		const { err } = await dataCollector({ query }, "command", context.tenantId!);
		if (err) return Response.json({ err: "Update failed" }, { status: 500 });
		return Response.json({ ok: true });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("account_protection.read", POSTHandler, { requireDbConfig: true });
export const PATCH = withAudit(withRouteAccess("account_protection.resolve", PATCHHandler, { requireDbConfig: true }));
