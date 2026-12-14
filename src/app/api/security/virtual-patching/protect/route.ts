import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { parseProtectInput } from "@/lib/security/patch-feed/protect";
import { applyProtect } from "@/lib/security/patch-feed/protect-store";
import { checkChange } from "@/lib/platform/change-control/settings";
import { rulesCaller } from "@/lib/security/rules/http";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
// SHIELD: free app protection — the plan's protected apps on the free tool.
import { refuseUnprotectedApp } from "@/lib/billing/app-protection";
// SHIELD: per-route request limits.
import { LIMITS_LAYER } from "@/lib/security/patch-feed/exposure";

export const dynamic = "force-dynamic";

// SHIELD: virtual patching — POST /api/security/virtual-patching/protect
//   { advisory, asset, layer: "edge" | "sdk" | "sdk_class", mode: "monitor" | "block" | "off",
//     confirmBlock?, changeComment? }
//
// Switches one advisory's virtual patch on or off for one app of the current
// environment, through the setting that already owns it
// (lib/security/patch-feed/protect.ts, protect-store.ts):
//   edge  the rules engine's pack override, saved as the Rules page saves:
//         collector.manage and policies.manage, guardrails, change control
//         (freeze 423, comment 400, approval 202), audited
//   sdk   the app's virtual_patch mode in its RASP settings: policies.manage
//         as the RASP settings route, plus the freeze and comment check
//   sdk_class  SHIELD: generic protection — the app's mode for the advisory's
//         RASP attack classes (lib/security/patch-feed/generic.ts), with the
//         same checks as sdk; switched back only when no other record in
//         force for that app still needs the class
//   edge_limits  SHIELD: per-route request limits — the advisory's Edge
//         request limits on the app's routes (protect-limits.ts), in the Edge
//         settings: also needs Edge manage permission, plus the freeze and
//         comment check
// A change that would block needs confirmBlock: true (409 confirm_block
// otherwise); "off" only undoes what this route switched on (409
// not_flow_enabled otherwise). Malformed JSON and bad fields are 400 and write
// nothing; an advisory that does not affect the app here is 404.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const input = parseProtectInput(parsed.data);
	if (!input.ok) return Response.json({ err: m.KCVE_INPUT_ERRORS[input.error] || m.MALFORMED_INPUTS, field: input.error }, { status: 400, headers: NO_STORE });

	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		throw err;
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });

	let caller = null;
	if (input.input.layer === "edge") {
		const [denied, rules] = await rulesCaller(request, true);
		if (denied) return denied;
		// Both resolve the caller's current environment; anything else is refused.
		if (rules.env.databaseConfigId !== scope.databaseConfigId) return Response.json({ err: m.PROJECT_ACCESS_REQUIRED }, { status: 403, headers: NO_STORE });
		caller = rules;
	} else {
		// SHIELD: per-route request limits — they are Edge settings: the caller must also manage Edge, in this environment.
		if (input.input.layer === LIMITS_LAYER) {
			const [denied, edge] = await rulesCaller(request, "threshold");
			if (denied) return denied;
			if (edge.env.databaseConfigId !== scope.databaseConfigId) return Response.json({ err: m.PROJECT_ACCESS_REQUIRED }, { status: 403, headers: NO_STORE });
		}
		// The rules engine's save checks change control itself; the RASP settings write gets the same freeze and comment check here.
		const [stopped] = await checkChange(scope.organisationId, scope.userId, input.input.comment);
		if (stopped) return stopped;
		if (input.input.mode !== "off") {
			const limited = await refuseUnprotectedApp(request, scope.organisationId, input.input.asset);
			if (limited) return limited;
		}
	}

	try {
		const outcome = await applyProtect({ databaseConfigId: scope.databaseConfigId, projectId: scope.projectId, userId: scope.userId || null, rulesCaller: caller }, input.input);
		switch (outcome.kind) {
			case "response":
				return outcome.response;
			case "not_affected":
				return Response.json({ err: m.KCVE_NOT_AFFECTED }, { status: 404, headers: NO_STORE });
			case "unavailable":
				return Response.json({ err: m.KCVE_SETTINGS_UNAVAILABLE }, { status: 503, headers: NO_STORE });
			case "refused":
				return Response.json({ err: m.KCVE_REFUSALS[outcome.reason], code: outcome.reason }, { status: 409, headers: NO_STORE });
			case "done":
				return Response.json({ data: { advisory: input.input.advisory, asset: input.input.asset, layer: input.input.layer, changed: outcome.changed, mode: outcome.mode, viaFlow: outcome.viaFlow } }, { headers: NO_STORE });
		}
	} catch (err) {
		consoleLog(`Known CVEs protect failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_PROTECT_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
