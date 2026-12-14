import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { commitRuleSet, rulesCaller } from "@/lib/security/rules/http";
import { getRuleSet } from "@/lib/security/rules/store";
import { getAutoAct, setAutoAct } from "@/lib/behavior/traffic/store";
import { parseProtectBody, withProtectRule } from "@/lib/behavior/traffic/block";
import { protectViewOf } from "@/lib/behavior/traffic/view";

export const dynamic = "force-dynamic";

// PUT /api/telemetry/behavior/learned/protect — { mode: off | monitor | challenge | block, minConfidence: 0.8–0.99, autoAct?: boolean }
//
// SHIELD: behavior learning — the view's protect control. `mode` and
// `minConfidence` are one rule of the environment's rule set (threat
// abnormal_behavior, subject client), saved through the rules engine's own
// commit (guardrails, change control, versions, audit). `autoAct` is the
// organisation's opt-in for anomaly rules to challenge or block by themselves
// (off: they record what they would have done). Both need the rules engine's
// manage permissions; the environment is the caller's current one.

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const json = await readJson(request);
	if (!json.ok) return malformed();
	const body = parseProtectBody(json.body);
	if (!body) return Response.json({ err: m.LB_ERROR_INVALID_PROTECT }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await rulesCaller(request, true);
	if (denied) return denied;
	const current = await getRuleSet(caller.env.databaseConfigId);
	const next = withProtectRule(current.set, body, m.LB_PROTECT_RULE_NAME, m.LB_PROTECT_RULE_NOTE);
	if (next) {
		const saved = await commitRuleSet({ caller, next, body: json.body, baseHash: current.hash, change: "updated" });
		if (!saved.ok) return saved;
	}
	const autoAct = body.autoAct === undefined ? await getAutoAct(caller.organisationId) : await setAutoAct(caller.organisationId, body.autoAct, caller.userId);
	const after = await getRuleSet(caller.env.databaseConfigId);
	return Response.json({ data: { protect: protectViewOf(after.set.rules, autoAct) } }, { headers: NO_STORE });
}

export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
