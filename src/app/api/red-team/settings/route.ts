import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { redTeamContext } from "@/lib/red-team/context";
import { errorResponse, NO_STORE, readBody } from "@/lib/red-team/http";
import { setEnabled } from "@/lib/red-team/store";
// SHIELD: red team — Business and up (lib/red-team/plan-gate.ts).
import { redTeamPlanRefusal } from "@/lib/red-team/plan-gate";

export const dynamic = "force-dynamic";

// SHIELD: red team — PUT /api/red-team/settings { enabled }: the
// organization's own switch. Off by default; turning it off stops every
// active run, turning it on clears a pulled kill switch.

async function PUTHandler(request: Request) {
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	if (typeof parsed.body.enabled !== "boolean") return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const c = await redTeamContext(request);
	if (c.denied) return c.denied;
	// Turning it off is never refused.
	if (parsed.body.enabled) {
		const unpaid = await redTeamPlanRefusal(request);
		if (unpaid) return unpaid;
	}
	try {
		const settings = await setEnabled(c, parsed.body.enabled);
		await recordAuditEvent({ action: parsed.body.enabled ? "red_team.enabled" : "red_team.disabled", targetType: "red_team_settings", targetId: c.organisationId, metadata: { tenantId: c.databaseConfigId } });
		return Response.json({ settings }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const PUT = withAudit(withRouteAccess("red_team.manage", PUTHandler, { organisationWide: true }));
