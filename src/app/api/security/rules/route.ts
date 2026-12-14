import { withAudit } from "@/lib/audit/route";
import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { commitRuleSet, problemResponse, rulesCaller, unknownManagedRule } from "@/lib/security/rules/http";
import { parseRuleSet, providersNamed } from "@/lib/security/rules/model";
// SHIELD: identity-aware access — sign-in rules name providers that exist.
import { listProviders } from "@/lib/security/identity-providers/store";
import getMessage from "@/constants/messages";
import { readRulesView } from "@/lib/security/rules/read";
// SHIELD: Edge firewall rules — a rule names IP sets that exist.
import { getNetworkFirewallSettings } from "@/lib/platform/edge/network-firewall-store";

export const dynamic = "force-dynamic";

// SHIELD: security rules engine (Security → Application security → Rules).
// GET /api/security/rules  the current environment's rule set, what each rule
//     compiles to in every layer (and in which apps that layer is active), the
//     evaluated order, the rules already in force elsewhere (read-through), the
//     layers' settings and whether the caller may change them.
// PUT /api/security/rules { rules, groups, baseHash?, changeComment?, confirmSettingChanges? }
//     replaces the rule set as a new version: validated whole (400 naming the
//     first bad rule), guardrails (400), change control (423 freeze, 400
//     comment, 202 for approval), 409 when newer work was saved meanwhile.
//     A set that needs an app's RASP setting changed (custom rules raised
//     from monitor to block) is a 409 `confirm_setting_changes` listing the
//     changes and their digest; the same request with
//     `confirmSettingChanges: <digest>` saves and writes them.

async function GETHandler(request: Request) {
	const [denied, caller] = await rulesCaller(request, false);
	if (denied) return denied;
	const view = await readRulesView({
		databaseConfigId: caller.env.databaseConfigId,
		organisationId: caller.organisationId,
		userId: caller.userId,
		canManage: caller.canManage,
		canManageThreshold: caller.canManageThreshold,
		canReadRasp: caller.canReadRasp,
		seeClientIps: await canSeeClientIps(request),
	});
	return Response.json(view, { headers: NO_STORE });
}

async function PUTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) return malformed();
	if (body.baseHash !== undefined && (typeof body.baseHash !== "string" || !/^[0-9a-f]{64}$/.test(body.baseHash))) return malformed();
	const set = parseRuleSet(body);
	if (!set.ok) return problemResponse(set.index, set.problem);
	const unknown = unknownManagedRule(set.set);
	if (unknown) return unknown;
	// SHIELD: one rules engine — threshold rules only need collector.manage (as response rules did); commitRuleSet refuses any other change without both.
	const [denied, caller] = await rulesCaller(request, "threshold");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const named = providersNamed(set.set);
	if (named.length) {
		const known = new Set((await listProviders(caller.env.databaseConfigId)).map((p) => p.slug));
		const missing = named.filter((id) => !known.has(id));
		if (missing.length) return Response.json({ err: getMessage().SR_PROVIDER_UNKNOWN(missing.join(", ")), problem: "sign_in" }, { status: 400, headers: NO_STORE });
	}
	const namedSets = Array.from(new Set(set.set.rules.flatMap((r) => (r.threat.kind === "edge_firewall" ? r.threat.ipSets : []))));
	// Only for a caller who may change every-time rules: commitRuleSet refuses anyone else (403) without saying what exists.
	if (namedSets.length && caller.canManage) {
		const known = new Set((await getNetworkFirewallSettings(caller.env.databaseConfigId)).groups.map((g) => g.name));
		const missing = namedSets.filter((g) => !known.has(g));
		if (missing.length) return Response.json({ err: getMessage().SR_IP_SET_UNKNOWN(missing.join(", ")), problem: "edge_firewall" }, { status: 400, headers: NO_STORE });
	}
	return commitRuleSet({ caller, next: set.set, body, baseHash: body.baseHash as string | undefined, change: "updated" });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
