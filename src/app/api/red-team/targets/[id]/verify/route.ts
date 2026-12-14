import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { errorResponse, NO_STORE, readBody, withRun, type IdParams } from "@/lib/red-team/http";
import { checkTarget } from "@/lib/red-team/store";
import { defaultVerifyDeps } from "@/lib/red-team/verify";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";
// SHIELD: red team — Business and up (lib/red-team/plan-gate.ts).
import { redTeamPlanRefusal } from "@/lib/red-team/plan-gate";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/targets/:id/verify { method }:
// checks ownership now by DNS TXT, the well-known file, or this
// environment's own Edge/SDK traffic (lib/red-team/verify.ts).

async function POSTHandler(request: Request, context: IdParams) {
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	const unpaid = await redTeamPlanRefusal(request);
	if (unpaid) return unpaid;
	try {
		const target = await checkTarget(r.c, r.id, parsed.body.method, await defaultVerifyDeps());
		await recordAuditEvent({
			action: "red_team.target.verify",
			targetType: "red_team_target",
			targetId: r.id,
			metadata: { tenantId: r.c.databaseConfigId, host: target.host, method: String(parsed.body.method).slice(0, 16), result: target.lastCheckResult },
		});
		return Response.json({ target }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("red_team.manage", POSTHandler)));
