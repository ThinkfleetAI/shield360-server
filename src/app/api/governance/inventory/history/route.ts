import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { DEFAULT_HISTORY_PAGE, MAX_HISTORY_PAGE, listHistory, parseDay, readHistoryDay } from "@/lib/platform/governance/inventory/lifecycle/store";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: inventory lifecycle — the daily inventory history of the caller's
// own database config.
//
// GET /api/governance/inventory/history?limit=&before=yyyy-mm-dd
//     one entry per recorded day, newest first: how many assets, and how many
//     were added, removed, changed or changed state since the day before.
// GET /api/governance/inventory/history?day=yyyy-mm-dd
//     one day's delta: each asset added, removed, changed or changed state.
//
// Asset keys, names, types, states and fingerprints only: no people,
// machines or usage.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const dayParam = params.get("day");
	const day = dayParam === null ? null : parseDay(dayParam);
	if (dayParam !== null && !day) return Response.json({ err: m.INVENTORY_INVALID_FILTER("day") }, { status: 400 });
	const beforeParam = params.get("before");
	const before = beforeParam === null ? null : parseDay(beforeParam);
	if (beforeParam !== null && !before) return Response.json({ err: m.INVENTORY_INVALID_FILTER("before") }, { status: 400 });
	const limitParam = params.get("limit");
	const limit = limitParam === null ? DEFAULT_HISTORY_PAGE : Number(limitParam);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_PAGE) return Response.json({ err: m.INVENTORY_INVALID_FILTER("limit") }, { status: 400 });

	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		if (day) {
			const found = await readHistoryDay(tenantId, day);
			if (!found) return Response.json({ err: m.INVENTORY_HISTORY_DAY_NOT_FOUND }, { status: 404 });
			return Response.json({ data: found });
		}
		return Response.json({ data: { entries: await listHistory(tenantId, { limit, before }) } });
	} catch (err) {
		consoleLog(`AI inventory history could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
