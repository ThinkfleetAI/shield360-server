import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readAppCalls } from "@/lib/platform/spend/app-calls";
import { appNameOf } from "@/lib/platform/spend/app-cost-shared";

export const dynamic = "force-dynamic";

// SHIELD: drill-down (F1) — GET /api/costs/applications/calls?app=&start=&end=:
// the priced calls behind one app's cost in the window
// (lib/platform/spend/app-calls.ts), for Finance's app panel. The tenant is
// the caller's own database config, never one named in the query.

const DAY = 86_400_000;
const MAX_DAYS = 92;

/** The window asked for: both ends parse, start before end, at most MAX_DAYS; the last 7 days when neither is given. */
function windowOf(start: string | null, end: string | null, now = new Date()): { start: Date; end: Date } | null {
	const e = end ? new Date(end) : now;
	const s = start ? new Date(start) : new Date(e.getTime() - 7 * DAY);
	if (Number.isNaN(e.getTime()) || Number.isNaN(s.getTime()) || s >= e || e.getTime() - s.getTime() > MAX_DAYS * DAY) return null;
	return { start: s, end: e };
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const app = appNameOf(params.get("app"));
	if (!app) return Response.json({ err: m.APP_CALLS_BAD_APP }, { status: 400 });
	const window = windowOf(params.get("start"), params.get("end"));
	if (!window) return Response.json({ err: m.APP_CALLS_BAD_WINDOW }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	try {
		return Response.json({ data: await readAppCalls(tenantId, window, app) }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const GET = withRouteAccess("costs.read", GETHandler, { requireDbConfig: true });
