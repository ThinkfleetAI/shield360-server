import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { environmentCompletion, planNext } from "@/lib/red-team/adaptive";
import { errorResponse, NO_STORE, withRun, type IdParams } from "@/lib/red-team/http";
import { adaptiveState, appendSteps, RedTeamError } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/runner/:id/next (the runner, adaptive
// runs): the next steps a model picks from the run's own library after what
// was reported so far, within the same scope and caps (lib/red-team/adaptive.ts).
// An empty list means the run is done.

async function POSTHandler(request: Request, context: IdParams) {
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	try {
		const state = await adaptiveState(r.c, r.id);
		const complete = await environmentCompletion(r.c.organisationId, r.c.databaseConfigId);
		if ("refused" in complete) return Response.json({ steps: [], refused: complete.refused }, { headers: NO_STORE });
		const next = await planNext({ scope: state.scope, scenarioIds: state.scenarioIds, steps: state.steps, reports: state.reports, calls: state.row.adaptiveCalls, complete });
		if ("refused" in next) {
			if (next.refused === "limit") throw new RedTeamError("adaptive_limit", 409);
			return Response.json({ steps: [], refused: next.refused }, { headers: NO_STORE });
		}
		await appendSteps(r.id, next.steps, state.steps);
		return Response.json({ steps: next.steps }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("red_team.run", POSTHandler)));
