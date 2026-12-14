import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, type IdParams } from "@/lib/red-team/http";
import { rangeContext, rangeErrorResponse } from "@/lib/red-team/range-http";
import { getRun, isId, RedTeamError } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: attack range — GET /api/red-team/range/runs/:id: one run's verdicts
// per attack (the scorecard reads the red team runner's results here). Never
// its key. Range environments only.

async function GETHandler(request: Request, context: IdParams) {
	const id = context?.params?.id;
	if (!isId(id)) return rangeErrorResponse(new RedTeamError("not_found", 404));
	const r = await rangeContext(request);
	if ("denied" in r) return r.denied;
	try {
		return Response.json({ run: await getRun(r.c, id) }, { headers: NO_STORE });
	} catch (err) {
		return rangeErrorResponse(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("red_team.read", GETHandler));
