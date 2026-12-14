import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { NO_STORE, type IdParams } from "@/lib/red-team/http";
import { rangeContext, rangeErrorResponse } from "@/lib/red-team/range-http";
import { isId, RedTeamError, stopRun } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: attack range — POST /api/red-team/range/runs/:id/stop: ends a range
// run (the orchestrator's kill switch and the end of every round). Edge stops
// recognizing the run's key at once. Range environments only.

async function POSTHandler(request: Request, context: IdParams) {
	const id = context?.params?.id;
	if (!isId(id)) return rangeErrorResponse(new RedTeamError("not_found", 404));
	const r = await rangeContext(request);
	if ("denied" in r) return r.denied;
	try {
		const run = await stopRun(r.c, id);
		await recordAuditEvent({ action: "red_team.run.stop", targetType: "red_team_run", targetId: id, metadata: { tenantId: r.c.databaseConfigId, status: run.status, via: r.c.via } });
		return Response.json({ run: { id: run.id, status: run.status } }, { headers: NO_STORE });
	} catch (err) {
		return rangeErrorResponse(err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("red_team.run", POSTHandler)));
