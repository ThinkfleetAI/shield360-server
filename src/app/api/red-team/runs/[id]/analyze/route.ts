import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readEvidence } from "@/lib/red-team/evidence";
import { errorResponse, NO_STORE, withRun, type IdParams } from "@/lib/red-team/http";
import { analyzeRun } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";
// SHIELD: red team — Business and up (lib/red-team/plan-gate.ts).
import { redTeamPlanRefusal } from "@/lib/red-team/plan-gate";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/runs/:id/analyze: "check again".
// Events can reach Shield360 after a run finishes; this correlates what was
// reported with what the layers recorded so far.

async function POSTHandler(request: Request, context: IdParams) {
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	const unpaid = await redTeamPlanRefusal(request);
	if (unpaid) return unpaid;
	try {
		return Response.json({ run: await analyzeRun(r.c, r.id, readEvidence) }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("red_team.run", POSTHandler)));
