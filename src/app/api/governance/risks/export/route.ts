import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { RISK_EXPORT_FORMATS, filterRisks, getRiskRegister, parseRiskFilters, risksCsv, type RiskExportFormat } from "@/lib/platform/governance/risk";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/governance/risks/export?format=csv|json&<list filters>
//
// The risk register for auditors: one row per risk in CSV, every risk in full
// (with its evidence summary) in JSON. Recorded as data access either way.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const format = (params.get("format") || "csv").toLowerCase();
	if (!(RISK_EXPORT_FORMATS as readonly string[]).includes(format)) return Response.json({ err: m.RISK_INVALID_FILTER("format") }, { status: 400 });
	const [filterErr, filters] = parseRiskFilters(params);
	if (filterErr || !filters) return Response.json({ err: filterErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const register = await getRiskRegister(tenantId);
		const risks = filterRisks(register.risks, filters);
		const day = register.generatedAt.slice(0, 10);
		const headers = { "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="shield360-ai-risks_${day}.${format}"` };
		if ((format as RiskExportFormat) === "json") {
			const body = { generatedAt: register.generatedAt, summary: register.summary, heatMap: register.heatMap, scoreThreshold: register.scoreThreshold, risks };
			return new Response(JSON.stringify(body, null, 2), { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
		}
		return new Response(risksCsv(risks), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" } });
	} catch (err) {
		consoleLog(`AI risk register export failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withAccessLog("risk.export", withRouteAccess("risk.read", GETHandler, { requireDbConfig: true }));
