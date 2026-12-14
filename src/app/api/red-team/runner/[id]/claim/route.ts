import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { errorResponse, NO_STORE, withRun, type IdParams } from "@/lib/red-team/http";
import { claimRun } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";
// SHIELD: red team — Business and up (lib/red-team/plan-gate.ts).
import { redTeamPlanRefusal } from "@/lib/red-team/plan-gate";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/runner/:id/claim (the runner, with an
// API key): takes a pending run once, inside its window, and answers its
// scope, steps and signing key. A second claim is a 409. The key is in the
// answer only; it is never logged or put in the audit record.

async function POSTHandler(request: Request, context: IdParams) {
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	const unpaid = await redTeamPlanRefusal(request);
	if (unpaid) return unpaid;
	try {
		const plan = await claimRun(r.c, r.id);
		await recordAuditEvent({ action: "red_team.run.claim", targetType: "red_team_run", targetId: r.id, metadata: { tenantId: r.c.databaseConfigId, via: r.c.via, steps: plan.steps.length, host: plan.scope.host } });
		return Response.json({ plan }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("red_team.run", POSTHandler)));
