import { withRouteAccess } from "@/lib/access/route-access";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { EMAIL_THREATS_TABLE } from "@/lib/platform/email-security/table-details";

export const dynamic = "force-dynamic";

async function GETHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const tp = tenantPredicate(context.tenantId!);

	try {
		const [totalRows, openRows, severityRows, typeRows] = await Promise.all([
			dataCollector({ query: `SELECT count() AS c FROM ${EMAIL_THREATS_TABLE} FINAL WHERE ${tp}` }, "query", context.tenantId!),
			dataCollector({ query: `SELECT count() AS c FROM ${EMAIL_THREATS_TABLE} FINAL WHERE ${tp} AND status = 'open'` }, "query", context.tenantId!),
			dataCollector({ query: `SELECT severity, count() AS c FROM ${EMAIL_THREATS_TABLE} FINAL WHERE ${tp} GROUP BY severity` }, "query", context.tenantId!),
			dataCollector({ query: `SELECT threat_type, count() AS c FROM ${EMAIL_THREATS_TABLE} FINAL WHERE ${tp} GROUP BY threat_type` }, "query", context.tenantId!),
		]);

		const total = Array.isArray(totalRows.data) ? Number(totalRows.data[0]?.c || 0) : 0;
		const open = Array.isArray(openRows.data) ? Number(openRows.data[0]?.c || 0) : 0;
		const bySeverity: Record<string, number> = {};
		if (Array.isArray(severityRows.data)) for (const r of severityRows.data) bySeverity[String(r.severity)] = Number(r.c || 0);
		const byType: Record<string, number> = {};
		if (Array.isArray(typeRows.data)) for (const r of typeRows.data) byType[String(r.threat_type)] = Number(r.c || 0);

		return Response.json({ total, open, bySeverity, byType });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const GET = withRouteAccess("account_protection.read", GETHandler, { requireDbConfig: true });
