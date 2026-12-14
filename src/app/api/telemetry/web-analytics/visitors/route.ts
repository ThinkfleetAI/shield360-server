import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { parseWaFilter } from "@/lib/platform/web-analytics/filters";
import { parseRange } from "@/lib/platform/web-analytics/params";
import { waVisitors } from "@/lib/platform/web-analytics/read";
import { badRequest, scopeOf, timelineAccessOf } from "@/lib/platform/web-analytics/routes";

export const dynamic = "force-dynamic";

// SHIELD: web analytics — identified visitors, and anonymous sessions grouped
// by fingerprint and address, or address alone. Addresses show as networks
// unless the caller may see full client addresses. A chart, tile or row that
// drills here narrows the sessions by acquisition source, audience slice, day
// or bounce; every filter is validated (400 when malformed) and bound as a
// parameter in the project-scoped, time-bounded, LIMITed read.
// GET /api/telemetry/web-analytics/visitors?range=24h|7d|30d|90d
//   [&referrer=&utm_source=&utm_medium=&utm_campaign=&utm_term=&utm_content=
//    &country=&device=&browser=&day=YYYY-MM-DD&bounced=1|0]

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const range = parseRange(params);
	if (!range) return badRequest("range");
	const parsed = parseWaFilter(params);
	if (!parsed.ok) return badRequest(parsed.field);
	const { clientIps } = await timelineAccessOf(request);
	return withAlertScope(request, (scope) => waVisitors(scopeOf(scope), range, clientIps, parsed.filter));
}

export const GET = withRouteAccess("observability.read", GETHandler);
