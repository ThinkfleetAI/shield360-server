import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { redTeamContext } from "@/lib/red-team/context";
import { errorResponse, NO_STORE } from "@/lib/red-team/http";
import { killAll } from "@/lib/red-team/store";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/kill: the global kill switch. Every
// active run of the organization stops (runners see it on their next check,
// within seconds) and red teaming stays off until someone who may manage it
// turns it back on. Anyone who may run attacks may pull it.

async function POSTHandler(request: Request) {
	const c = await redTeamContext(request);
	if (c.denied) return c.denied;
	try {
		const { stopped } = await killAll(c);
		await recordAuditEvent({ action: "red_team.killed", targetType: "red_team_settings", targetId: c.organisationId, metadata: { tenantId: c.databaseConfigId, stopped } });
		return Response.json({ stopped }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withAudit(withRouteAccess("red_team.run", POSTHandler, { organisationWide: true }));
