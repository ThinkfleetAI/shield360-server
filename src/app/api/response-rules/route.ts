import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { maskTarget } from "@/lib/platform/response-rules/judge";
import { invalid, malformed, NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { parseRuleBody, type ResponseOverview } from "@/lib/platform/response-rules/shared";
import { createRule, getResponseSettings, listActions, listAllow } from "@/lib/platform/response-rules/store";
// SHIELD: one rules engine — response rules are threshold rules of the rule set; this route reads them and no longer writes.
import { listThresholdRuleViews, thresholdSource } from "@/lib/security/rules/threshold";
import { rulesEngineOwns } from "@/lib/security/rules/threshold-http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: response rules (Security → WAF → Response rules).
// GET  /api/response-rules  the current environment's rules, allow list and
//      activity, with the organisation's AI auto-block setting. Full client
//      addresses only for people who may block one (as on WAF events).
// POST /api/response-rules  409 `managed_by_rules_engine`: a response rule is a
//      threshold rule of the rule set now (PUT /api/security/rules). Under the
//      rollback flag (SHIELD360_THRESHOLD_RULES_SOURCE=legacy) it writes the old
//      table as before.

async function GETHandler(request: Request) {
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const [rules, allowList, actions, settings, canManage] = await Promise.all([
		listThresholdRuleViews(caller.env.databaseConfigId, caller.userId),
		listAllow(caller.env.databaseConfigId),
		listActions(caller.env.databaseConfigId),
		getResponseSettings(caller.organisationId),
		canSeeClientIps(request),
	]);
	const overview: ResponseOverview = {
		rules,
		allowList: canManage ? allowList : allowList.map((e) => ({ ...e, value: e.value.startsWith("key:") || e.value.startsWith("as:") ? e.value : maskTarget("client_ip", e.value) })),
		actions: canManage ? actions : actions.map((a) => ({ ...a, target: a.targetKind === "client_ip" ? maskTarget("client_ip", a.target) : a.target })),
		settings,
		canManage,
		callerAddress: canManage ? caller.callerAddress : null,
	};
	return Response.json(overview, { headers: NO_STORE });
}

async function POSTHandler(request: Request) {
	if (thresholdSource() === "rules") return rulesEngineOwns();
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const rule = parseRuleBody(parsed.body);
	if (!rule.ok) return invalid(rule.field);
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const created = await createRule(caller.env, caller.userId, rule.rule);
	if (created === "full") return Response.json({ err: getMessage().RESPONSE_RULES_FULL }, { status: 409, headers: NO_STORE });
	await recordAuditEvent({
		action: "response_rule.create",
		targetType: "response_rule",
		targetId: created.id,
		metadata: { tenantId: caller.env.databaseConfigId, trigger: created.trigger, action: created.action, mode: created.mode, ttlMinutes: created.blockTtlMinutes },
	}).catch(() => undefined);
	return Response.json(created, { status: 201, headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
