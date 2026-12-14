import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { invalid, malformed, NO_STORE, paramOf, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { isResponseId, parseRuleBody } from "@/lib/platform/response-rules/shared";
import { deleteRule, updateRule } from "@/lib/platform/response-rules/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
// SHIELD: one rules engine — response rules are threshold rules of the rule set: changed there.
import { thresholdSource } from "@/lib/security/rules/threshold";
import { rulesEngineOwns } from "@/lib/security/rules/threshold-http";

export const dynamic = "force-dynamic";

// SHIELD: response rules — PUT changes one rule of the current environment
// (the whole rule), DELETE removes it. What it already did stays in the
// activity, and a challenge or block in force runs to its TTL unless undone.
// SHIELD: one rules engine — both answer 409 `managed_by_rules_engine` (change
// the rule with PUT /api/security/rules), except under the rollback flag.

async function PUTHandler(request: Request, context: unknown) {
	if (thresholdSource() === "rules") return rulesEngineOwns();
	const id = await paramOf(context, "ruleId");
	if (!isResponseId(id)) return invalid("id");
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const rule = parseRuleBody(parsed.body);
	if (!rule.ok) return invalid(rule.field);
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const updated = await updateRule(caller.env.databaseConfigId, id, caller.userId, rule.rule);
	if (!updated) return Response.json({ err: getMessage().RESPONSE_NOT_FOUND }, { status: 404, headers: NO_STORE });
	await recordAuditEvent({
		action: "response_rule.update",
		targetType: "response_rule",
		targetId: id,
		metadata: { tenantId: caller.env.databaseConfigId, enabled: updated.enabled, trigger: updated.trigger, action: updated.action, mode: updated.mode, ttlMinutes: updated.blockTtlMinutes },
	}).catch(() => undefined);
	return Response.json(updated, { headers: NO_STORE });
}

async function DELETEHandler(request: Request, context: unknown) {
	if (thresholdSource() === "rules") return rulesEngineOwns();
	const id = await paramOf(context, "ruleId");
	if (!isResponseId(id)) return invalid("id");
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	if (!(await deleteRule(caller.env.databaseConfigId, id))) return Response.json({ err: getMessage().RESPONSE_NOT_FOUND }, { status: 404, headers: NO_STORE });
	await recordAuditEvent({ action: "response_rule.delete", targetType: "response_rule", targetId: id, metadata: { tenantId: caller.env.databaseConfigId } }).catch(() => undefined);
	return Response.json({ deleted: true }, { headers: NO_STORE });
}

export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
export const DELETE = withAudit(withCurrentOrganisationPermission("collector.manage", DELETEHandler));
