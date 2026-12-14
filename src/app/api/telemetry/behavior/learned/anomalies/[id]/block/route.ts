import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { NO_STORE, paramOf, responseCaller } from "@/lib/platform/response-rules/http";
import { blockAnomalyTarget } from "@/lib/behavior/traffic/block";

export const dynamic = "force-dynamic";

// POST /api/telemetry/behavior/learned/anomalies/<id>/block
//
// SHIELD: behavior learning — the view's "Block" for an anomaly with a
// client network to act on, in the caller's current environment
// (collector.manage, like a response rule's block). It is a response action:
// the response rules' guardrails (allow lists, private and reserved
// addresses, the caller's own address, addresses people use the console
// from), a 60-minute TTL, undo on the response rules page, and an audit
// record (withAudit). No body.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const id = await paramOf(context, "id");
	if (!id || !ID.test(id)) return Response.json({ err: m.BEHAVIOR_ERROR_INVALID_ID }, { status: 400, headers: NO_STORE });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const result = await blockAnomalyTarget(caller.env, id, caller.userId, caller.callerAddress);
	if (!result.ok) {
		const status = result.reason === "not_found" ? 404 : 400;
		return Response.json({ err: m.LB_BLOCK_REFUSED[result.reason], reason: result.reason }, { status, headers: NO_STORE });
	}
	return Response.json({ data: { responseActionId: result.responseActionId, target: result.target, ttlMinutes: result.ttlMinutes } }, { headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
