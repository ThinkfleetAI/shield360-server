import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, readBody } from "@/lib/red-team/http";
import { parseRangeWindow, rangeDefendEvents } from "@/lib/red-team/range";
import { rangeContext, rangeErrorResponse, rangeInvalid } from "@/lib/red-team/range-http";

export const dynamic = "force-dynamic";

// SHIELD: attack range — POST /api/red-team/range/defend-events { start, end }:
// Defend's decisions, trap hits and failed sign-ins for the range target in
// the window (#1030), with the client type it saw (#1035). Needs red_team.read
// and collector.read. Range environments only.

async function POSTHandler(request: Request) {
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	const window = parseRangeWindow(parsed.body);
	if (!window) return rangeInvalid();
	const denied = await requireRouteAccess("collector.read", request);
	if (denied) return denied;
	const r = await rangeContext(request);
	if ("denied" in r) return r.denied;
	try {
		return Response.json({ events: await rangeDefendEvents(r.c, window) }, { headers: NO_STORE });
	} catch (err) {
		return rangeErrorResponse(err);
	}
}

export const POST = withRouteAccess("red_team.read", POSTHandler);
