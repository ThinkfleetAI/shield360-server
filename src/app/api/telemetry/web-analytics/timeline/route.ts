import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { namesFullAddress, parseRange, parseSubject } from "@/lib/platform/web-analytics/params";
import { waTimeline } from "@/lib/platform/web-analytics/read";
import { badRequest, scopeOf, timelineAccessOf } from "@/lib/platform/web-analytics/routes";

export const dynamic = "force-dynamic";

// SHIELD: web analytics — one visitor's, session's, fingerprint's or
// address's page views with their sections, in order, and the identifiers
// linked to it. For an address or network, also its Edge requests and the
// RASP findings in their traces (read-only, bounded by the range and a row
// limit), for callers with the runtime-protection view. A full address may
// be looked up only by someone who may see full addresses.
// GET /api/telemetry/web-analytics/timeline?kind=visitor|session|fingerprint|ip&value=…[&ip=…]&range=…

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const range = parseRange(params);
	if (!range) return badRequest("range");
	const parsed = parseSubject(params);
	if (!parsed.ok) return badRequest(parsed.field);
	const access = await timelineAccessOf(request);
	if (namesFullAddress(parsed.subject) && !access.clientIps) return Response.json({ err: getMessage().WA_ADDRESS_HIDDEN }, { status: 403 });
	return withAlertScope(request, (scope) => waTimeline(scopeOf(scope), range, parsed.subject, access));
}

export const GET = withRouteAccess("observability.read", GETHandler);
