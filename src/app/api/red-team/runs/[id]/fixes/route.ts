import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { draftRule } from "@/lib/red-team/fix";
import { errorResponse, NO_STORE, readBody, withRun, type IdParams } from "@/lib/red-team/http";
import { fixOf } from "@/lib/red-team/store";
import { commitRuleSet, rulesCaller } from "@/lib/security/rules/http";
import { RULE_LIMITS } from "@/lib/security/rules/model";
import { getRuleSet } from "@/lib/security/rules/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";
// SHIELD: red team — Business and up (lib/red-team/plan-gate.ts).
import { redTeamPlanRefusal } from "@/lib/red-team/plan-gate";

export const dynamic = "force-dynamic";

// SHIELD: red team — POST /api/red-team/runs/:id/fixes { scenarioId }: adds
// the rule proposed for a missed attack to this environment's rule set,
// turned off. Needs the permission to run red team attacks and to change
// security rules; the save is the rules engine's own (guardrails, change
// control: 202 when it waits for approval, 409 when newer work was saved).

const SCENARIO = /^[a-z0-9-]{1,40}$/;

async function POSTHandler(request: Request, context: IdParams) {
	const m = getMessage();
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	const scenarioId = parsed.body.scenarioId;
	if (typeof scenarioId !== "string" || !SCENARIO.test(scenarioId)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const r = await withRun(request, context);
	if ("denied" in r) return r.denied;
	const unpaid = await redTeamPlanRefusal(request);
	if (unpaid) return unpaid;
	const [denied, caller] = await rulesCaller(request, true);
	if (denied) return denied;
	if (caller.env.databaseConfigId !== r.c.databaseConfigId) return Response.json({ err: m.RT_ERRORS.not_found, code: "not_found" }, { status: 404, headers: NO_STORE });
	try {
		const result = await fixOf(r.c, r.id, scenarioId);
		const title = m.RT_SCENARIOS[scenarioId]?.title ?? scenarioId;
		const rule = result.fix?.rule ? draftRule(result.fix.rule, m.RT_DRAFT_RULE_NAME(title), m.RT_FIX_COMMENT(title, r.id)) : null;
		if (!rule) return Response.json({ err: m.RT_ERRORS.no_fix, code: "no_fix" }, { status: 404, headers: NO_STORE });
		const current = await getRuleSet(r.c.databaseConfigId);
		if (current.set.rules.length >= RULE_LIMITS.rules) return Response.json({ err: m.RT_ERRORS.too_many_rules, code: "too_many_rules" }, { status: 400, headers: NO_STORE });
		return commitRuleSet({
			caller,
			next: { ...current.set, rules: [...current.set.rules, rule] },
			body: { [CHANGE_COMMENT_FIELD]: m.RT_FIX_COMMENT(title, r.id) },
			baseHash: current.hash,
			change: "updated",
		});
	} catch (err) {
		return errorResponse(err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("red_team.run", POSTHandler)));
