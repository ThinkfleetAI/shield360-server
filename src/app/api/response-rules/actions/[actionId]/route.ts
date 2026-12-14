import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { invalid, malformed, NO_STORE, paramOf, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { isResponseId, parseActionOp } from "@/lib/platform/response-rules/shared";
import { actOn } from "@/lib/platform/response-rules/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: response rules — POST { op } on one fired rule: "undo" ends a
// challenge or block now, "approve" puts a pending one in force for its TTL,
// "reject" drops a pending one. An approval never acts on the approver's own
// address, an allow-listed one or a protected one.

const STATUS = { not_found: 404, conflict: 409, caller_address: 409, allow_listed: 409, protected: 409 } as const;

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const id = await paramOf(context, "actionId");
	if (!isResponseId(id)) return invalid("id");
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const op = parseActionOp(parsed.body);
	if (!op) return invalid("op");
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const result = await actOn(caller.env, id, op, caller.userId, caller.callerAddress);
	if (!result.ok) return Response.json({ err: m.RESPONSE_ACTION_REFUSED[result.reason], reason: result.reason }, { status: STATUS[result.reason], headers: NO_STORE });
	await recordAuditEvent({
		action: `response_rule.action.${op}`,
		targetType: "response_action",
		targetId: id,
		metadata: { tenantId: caller.env.databaseConfigId, outcome: result.action.outcome, targetKind: result.action.targetKind, target: result.action.target },
	}).catch(() => undefined);
	return Response.json(result.action, { headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
