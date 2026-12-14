import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { parsePath, parseRange, parseSessionSort } from "@/lib/platform/web-analytics/params";
import { waPage } from "@/lib/platform/web-analytics/read";
import { badRequest, scopeOf, timelineAccessOf } from "@/lib/platform/web-analytics/routes";

export const dynamic = "force-dynamic";

// SHIELD: web analytics — one page: its section funnel (in page order) and
// the sessions that viewed it, each opening its visitor's timeline. A page
// tile drills to those sessions ordered by its measure (sort).
// GET /api/telemetry/web-analytics/page?path=/…&range=24h|7d|30d|90d[&sort=recent|views|engaged|scroll]

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const range = parseRange(params);
	const path = parsePath(params);
	const sort = parseSessionSort(params);
	if (!range) return badRequest("range");
	if (!path) return badRequest("path");
	if (!sort) return badRequest("sort");
	const { clientIps } = await timelineAccessOf(request);
	return withAlertScope(request, (scope) => waPage(scopeOf(scope), range, path, clientIps ? "address" : "network", sort));
}

export const GET = withRouteAccess("observability.read", GETHandler);
