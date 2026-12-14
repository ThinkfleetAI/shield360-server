import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { readEvidence } from "@/lib/red-team/evidence";
import { errorResponse, NO_STORE, withRun, type IdParams } from "@/lib/red-team/http";
import { analyzeRun } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/runner/:id/finish (the runner, when
// done): the run is analyzed and completed; its key stops working at Edge
// on the next policy refresh.

async function POSTHandler(request: Request, context: IdParams) {
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	try {
		const run = await analyzeRun(r.c, r.id, readEvidence);
		await recordAuditEvent({
			action: "red_team.run.finish",
			targetType: "red_team_run",
			targetId: r.id,
			metadata: { tenantId: r.c.databaseConfigId, status: run.status, score: run.score, caught: run.summary?.caught, reported: run.summary?.reported, missed: run.summary?.missed, steps: run.reportedSteps },
		});
		return Response.json({ run }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("red_team.run", POSTHandler)));
