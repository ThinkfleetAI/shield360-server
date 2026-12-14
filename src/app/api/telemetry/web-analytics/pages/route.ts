import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { parseRange } from "@/lib/platform/web-analytics/params";
import { waPages } from "@/lib/platform/web-analytics/read";
import { badRequest, scopeOf } from "@/lib/platform/web-analytics/routes";

export const dynamic = "force-dynamic";

// SHIELD: web analytics — top pages: views, visitors, engaged time, scroll depth and exit rate.
// GET /api/telemetry/web-analytics/pages?range=24h|7d|30d|90d

async function GETHandler(request: Request) {
	const range = parseRange(new URL(request.url).searchParams);
	if (!range) return badRequest("range");
	return withAlertScope(request, (scope) => waPages(scopeOf(scope), range));
}

export const GET = withRouteAccess("observability.read", GETHandler);
