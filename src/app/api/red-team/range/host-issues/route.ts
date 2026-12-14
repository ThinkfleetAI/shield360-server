import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, readBody } from "@/lib/red-team/http";
import { parseRangeWindow, rangeHostIssues } from "@/lib/red-team/range";
import { rangeContext, rangeErrorResponse, rangeInvalid } from "@/lib/red-team/range-http";

export const dynamic = "force-dynamic";

// SHIELD: attack range — POST /api/red-team/range/host-issues { start, end }:
// the host agent's detections in the range environment within the window,
// with what the host did about each. Needs red_team.read and collector.read.
// Range environments only.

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
		return Response.json({ issues: await rangeHostIssues(r.c, window) }, { headers: NO_STORE });
	} catch (err) {
		return rangeErrorResponse(err);
	}
}

export const POST = withRouteAccess("red_team.read", POSTHandler);
