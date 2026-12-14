import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { redTeamContext } from "@/lib/red-team/context";
import { errorResponse, NO_STORE, readBody } from "@/lib/red-team/http";
import { createRun } from "@/lib/red-team/store";
import { defaultVerifyDeps } from "@/lib/red-team/verify";
// SHIELD: red team — Business and up (lib/red-team/plan-gate.ts).
import { redTeamPlanRefusal } from "@/lib/red-team/plan-gate";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/runs { targetId, scope, scenarioIds, mode }:
// a run, planned against a verified host within the written scope (400
// naming the scope problem). It waits for the customer's runner:
// `shield360 redteam run --run <id>`. Refused while red teaming is off for
// the platform (423) or the organization (403), or the kill switch is on (423).

async function POSTHandler(request: Request) {
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	const c = await redTeamContext(request);
	if (c.denied) return c.denied;
	const unpaid = await redTeamPlanRefusal(request);
	if (unpaid) return unpaid;
	try {
		const { lookup } = await defaultVerifyDeps();
		const run = await createRun(c, { targetId: parsed.body.targetId, scope: parsed.body.scope, scenarioIds: parsed.body.scenarioIds, mode: parsed.body.mode }, lookup);
		await recordAuditEvent({
			action: "red_team.run.create",
			targetType: "red_team_run",
			targetId: run.id,
			metadata: { tenantId: c.databaseConfigId, host: run.host, mode: run.mode, scenarios: run.scenarioIds.join(","), steps: run.plannedSteps, maxRps: run.scope?.maxRps, windowEnd: run.expiresAt },
		});
		return Response.json({ run }, { status: 201, headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withAudit(withRouteAccess("red_team.run", POSTHandler));
