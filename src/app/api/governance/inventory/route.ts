import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { applyFilters, auditorListRow, getInventory, listRow, parseInventoryFilters } from "@/lib/platform/governance/inventory";
import { currentPrincipal } from "@/lib/rbac/permissions";
// SHIELD: each asset's risk score, worked out on read.
import { scoreInventory } from "@/lib/platform/governance/risk";
// SHIELD: inventory lifecycle — each asset's lifecycle state, stored by the scan.
import { emptyCounts } from "@/lib/platform/governance/inventory/lifecycle/model";
import { lifecycleStates } from "@/lib/platform/governance/inventory/lifecycle/store";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/governance/inventory?type=&status=&risk=&owner=&vendor=&q=&lifecycle=
//
// The AI inventory of the caller's own database config: every AI tool, model,
// agent, vendor and key in use, with its approval and what people recorded
// about it. The list carries counts of people and machines, not their names;
// those are on the asset's own page, which is access-logged.
//
// SHIELD: each row carries its risk score (0–100) and band; `score=` filters
// by band.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [filterErr, filters] = parseInventoryFilters(new URL(request.url).searchParams);
	if (filterErr || !filters) return Response.json({ err: filterErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const full = await getInventory(tenantId);
		// SHIELD: inventory lifecycle — counted over the whole register, as the summary is; the list still shows when it cannot be read.
		const lifecycle = await lifecycleStates(tenantId, full.assets).catch((err) => {
			consoleLog(`AI inventory lifecycle could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			return null;
		});
		const lifecycleCounts = emptyCounts();
		for (const state of Array.from(lifecycle?.values() ?? [])) lifecycleCounts[state] += 1;
		const report = applyFilters(full, filters);
		const { scores, threshold, unavailable } = await scoreInventory(tenantId, report.assets);
		// SHIELD: auditor access — an Auditor's rows leave out usage.
		const principal = await currentPrincipal(request);
		const row = principal?.auditor ? auditorListRow : listRow;
		const assets = report.assets
			.filter((a) => !filters.score || scores.get(a.key)?.level === filters.score)
			.filter((a) => !filters.lifecycle || lifecycle?.get(a.key) === filters.lifecycle)
			.map((a) => ({ ...row(a), riskScore: scores.get(a.key)?.score ?? 0, riskScoreLevel: scores.get(a.key)?.level ?? "low", lifecycle: lifecycle?.get(a.key) ?? null }));
		return Response.json({ data: { ...report, assets, scoreThreshold: threshold, scoreUnavailable: unavailable, lifecycleCounts, lifecycleUnavailable: !lifecycle } });
	} catch (err) {
		consoleLog(`AI inventory could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
