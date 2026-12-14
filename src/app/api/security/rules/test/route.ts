import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { consoleAddresses } from "@/lib/platform/response-rules/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { checkGuardrails } from "@/lib/security/rules/guardrails";
import { problemResponse, rulesCaller, unknownManagedRule } from "@/lib/security/rules/http";
import { parseRuleSet, RULE_ID } from "@/lib/security/rules/model";
import { compileView, readAuthContext, readInventory, readLayers, readTest } from "@/lib/security/rules/read";
import { getRuleSet } from "@/lib/security/rules/store";
import type { TestView } from "@/lib/security/rules/view";

export const dynamic = "force-dynamic";

// SHIELD: security rules engine — POST /api/security/rules/test { rules,
// groups, ruleId }: a draft rule set (nothing is saved) compiled for every
// layer, the guardrail it would break if any, and what the one rule would
// have matched over the last 24 hours with a few masked examples.

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.ruleId !== "string" || !RULE_ID.test(body.ruleId)) return malformed();
	const set = parseRuleSet(body);
	if (!set.ok) return problemResponse(set.index, set.problem);
	const unknown = unknownManagedRule(set.set);
	if (unknown) return unknown;
	const rule = set.set.rules.find((r) => r.id === body.ruleId);
	if (!rule) return malformed();
	const [denied, caller] = await rulesCaller(request, false);
	if (denied) return denied;
	const dbId = caller.env.databaseConfigId;
	const unavailable: Parameters<typeof readLayers>[2] = [];
	const [stored, layers] = await Promise.all([getRuleSet(dbId), readLayers(dbId, caller.canReadRasp, unavailable)]);
	const inv = await readInventory(dbId, stored, layers.raspRows);
	const names = Array.from(new Set([...Array.from(inv.apps.keys()), ...rule.target.apps])).sort();
	// SHIELD: Defend — the apps running it, so a draft's notes say where it is installed.
	const defendApps = await import("@/lib/security/defend/store").then(({ installedApps }) => installedApps(dbId)).then((rows) => rows.map((r) => r.app)).catch(() => []);
	const { compiled } = compileView(set.set, layers, inv, names, [], await readAuthContext(dbId), defendApps);
	const refused = checkGuardrails({ rules: [rule], groups: set.set.groups }, await consoleAddresses(caller.organisationId), caller.callerAddress);
	const traffic = await readTest(dbId, rule);
	const view: TestView = {
		compiled: compiled.find((c) => c.id === rule.id) ?? null,
		...traffic,
		refusal: refused ? { reason: refused.reason, ...(refused.address ? { address: refused.address } : {}) } : null,
	};
	return Response.json(view, { headers: NO_STORE });
}

export const POST = withCurrentOrganisationPermission("collector.read", POSTHandler);
