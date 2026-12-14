import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { EXPORT_FORMATS, applyFilters, getInventory, inventoryCsv, parseInventoryFilters, type ExportFormat } from "@/lib/platform/governance/inventory";
// SHIELD: the export carries each asset's risk score.
import { scoreInventory } from "@/lib/platform/governance/risk";
// SHIELD: inventory lifecycle — the inventory as it stood on a day, from the daily snapshots.
import { parseDay, readSnapshotAsOf } from "@/lib/platform/governance/inventory/lifecycle/store";
import { snapshotCsv } from "@/lib/platform/governance/inventory/lifecycle/export";
// SHIELD: NAIC AI system register — each asset's profile and tier.
import { getSystemRegister } from "@/lib/platform/governance/ai-systems";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/governance/inventory/export?format=csv|json&<list filters>
//
// The register for auditors. CSV has one row per asset with counts of people
// and machines; JSON carries every asset in full, with its evidence and the
// people and machines using it. Recorded as data access either way.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const format = (params.get("format") || "csv").toLowerCase();
	if (!(EXPORT_FORMATS as readonly string[]).includes(format)) return Response.json({ err: m.INVENTORY_INVALID_FILTER("format") }, { status: 400 });
	const [filterErr, filters] = parseInventoryFilters(params);
	if (filterErr || !filters) return Response.json({ err: filterErr }, { status: 400 });
	// SHIELD: inventory lifecycle — `asOf=yyyy-mm-dd` exports that day's snapshot instead.
	const asOfParam = params.get("asOf");
	const asOf = asOfParam === null ? null : parseDay(asOfParam);
	if (asOfParam !== null && !asOf) return Response.json({ err: m.INVENTORY_INVALID_FILTER("asOf") }, { status: 400 });
	// SHIELD: auditor access — the export names people and machines and carries spend.
	const { refuseAuditor } = await import("@/lib/auditor/route");
	const auditorRefused = await refuseAuditor(request);
	if (auditorRefused) return auditorRefused;
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		if (asOf) {
			const snapshot = await readSnapshotAsOf(tenantId, asOf);
			if (!snapshot) return Response.json({ err: m.INVENTORY_HISTORY_DAY_NOT_FOUND }, { status: 404 });
			const entries = snapshot.entries.filter((e) => (!filters.type || e.t === filters.type) && (!filters.lifecycle || e.s === filters.lifecycle));
			const headers = { "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="shield360-ai-inventory_as-of_${snapshot.day}.${format}"` };
			if ((format as ExportFormat) === "json") {
				const assets = entries.map((e) => ({ key: e.k, type: e.t, name: e.n, vendor: e.v, lifecycle: e.s, fingerprint: e.f }));
				return new Response(JSON.stringify({ asOf: snapshot.day, requested: asOfParam, assets }, null, 2), { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
			}
			return new Response(snapshotCsv(snapshot.day, entries), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" } });
		}
		const filtered = applyFilters(await getInventory(tenantId), filters);
		const { scores } = await scoreInventory(tenantId, filtered.assets);
		const report = { ...filtered, assets: filtered.assets.filter((a) => !filters.score || scores.get(a.key)?.level === filters.score) };
		const day = report.generatedAt.slice(0, 10);
		const headers = { "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="shield360-ai-inventory_${day}.${format}"` };
		// SHIELD: NAIC AI system register — the export still answers when the register cannot be read, without its columns.
		const register = await getSystemRegister(tenantId).catch((err) => {
			consoleLog(`AI system register could not be read for the export: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			return null;
		});
		if ((format as ExportFormat) === "json") {
			const assets = report.assets.map((a) => ({ ...a, riskScore: scores.get(a.key) ?? null, ...(register ? { aiSystemProfile: register.profiles.get(a.key) ?? null } : {}) }));
			const methodology = register ? { riskMethodology: register.methodology } : {};
			return new Response(JSON.stringify({ ...report, ...methodology, assets }, null, 2), { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
		}
		return new Response(inventoryCsv(report, scores, register?.profiles), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" } });
	} catch (err) {
		consoleLog(`AI inventory export failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withAccessLog(
	"inventory.export",
	withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true })
);
