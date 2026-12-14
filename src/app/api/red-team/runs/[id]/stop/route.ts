import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { errorResponse, NO_STORE, withRun, type IdParams } from "@/lib/red-team/http";
import { stopRun } from "@/lib/red-team/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/runs/:id/stop: the per-run kill
// switch. The runner stops on its next check (it checks between batches).

async function POSTHandler(request: Request, context: IdParams) {
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	try {
		const run = await stopRun(r.c, r.id);
		await recordAuditEvent({ action: "red_team.run.stop", targetType: "red_team_run", targetId: r.id, metadata: { tenantId: r.c.databaseConfigId, status: run.status } });
		return Response.json({ run }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("red_team.run", POSTHandler)));
