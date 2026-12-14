import getMessage from "@/constants/messages";
import { AlertError, alertScope } from "@/lib/alerts/scope";
import { readAppOverview } from "@/lib/apps/overview";
import { isAppOverviewRange } from "@/lib/apps/overview-shared";
import { withAccessLog } from "@/lib/audit/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { withDbConfigAccess } from "@/lib/rbac/route";
import { appNameOf } from "@/lib/security/app-identity";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: app overview — GET /api/apps/overview?app=<service>&range=1h|24h|7d
//
// One app's health for its Overview tab: performance, open problems, logs by
// severity and security. There is no single permission for it: each part is
// read only when the caller's role reads that tab's own route, and one it
// does not comes back as "denied" with nothing in it. The environment is the
// caller's current one (alertScope); nothing in the request names one.
// Recorded as data access.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const app = appNameOf(params.get("app"));
	if (!app) return Response.json({ err: m.APPSEC_INVALID_APP }, { status: 400, headers: NO_STORE });
	const range = params.get("range") ?? "24h";
	if (!isAppOverviewRange(range)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	try {
		const scope = await alertScope(request);
		const principal = await currentPrincipal(request);
		const data = await readAppOverview(scope, { permissions: principal?.permissions ?? new Set<string>(), auditor: Boolean(principal?.auditor) }, app, range);
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof AlertError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		consoleLog(`App overview failed (${err instanceof Error ? err.name : "error"})`);
		return Response.json({ err: m.APP_OVERVIEW_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withAccessLog("apps.overview.read", withDbConfigAccess(GETHandler));
