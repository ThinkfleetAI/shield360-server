import { withRouteAccess } from "@/lib/access/route-access";
import { errorResponse, NO_STORE, withRun, type IdParams } from "@/lib/red-team/http";
import { runnerStatus } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: red team — GET /api/red-team/runner/:id/status (the runner, between
// batches): proceed false means stop now: the run was stopped, the kill
// switch was pulled, red teaming was turned off or the window ended.

async function GETHandler(request: Request, context: IdParams) {
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	try {
		return Response.json(await runnerStatus(r.c, r.id), { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("red_team.run", GETHandler));
