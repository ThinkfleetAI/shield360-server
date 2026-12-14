import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { parseRange } from "@/lib/platform/web-analytics/params";
import { waOverview } from "@/lib/platform/web-analytics/read";
import { badRequest, hasLiveBrowserKey, scopeOf } from "@/lib/platform/web-analytics/routes";

export const dynamic = "force-dynamic";

// SHIELD: web analytics — the Overview tab: visitors, page views, engaged
// time, bounce rate, live visitors and the daily trend, for the caller's
// project and environment.
// GET /api/telemetry/web-analytics?range=24h|7d|30d|90d

async function GETHandler(request: Request) {
	const range = parseRange(new URL(request.url).searchParams);
	if (!range) return badRequest("range");
	return withAlertScope(request, async (scope) => waOverview(scopeOf(scope), range, await hasLiveBrowserKey(scope.databaseConfigId)));
}

export const GET = withRouteAccess("observability.read", GETHandler);
