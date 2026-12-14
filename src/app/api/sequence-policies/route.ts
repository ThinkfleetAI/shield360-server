import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readPolicyJson, withPolicyScope } from "@/lib/platform/sequence-policies/scope";
import { createCustomPolicy, getSettings, listPolicies } from "@/lib/platform/sequence-policies/store";

export const dynamic = "force-dynamic";

// SHIELD: sequence policies of the caller's current project and environment.
//
// GET  /api/sequence-policies — every policy (built-in and the organisation's
//      own) with whether it is on and its mode, and the settings.
// POST /api/sequence-policies — add a policy. The rule is compiled and its
//      fixtures checked on the server; the config is never taken from the body.

async function GETHandler(request: Request) {
	return withPolicyScope(request, async (scope) => {
		const [policies, settings] = await Promise.all([listPolicies(scope.databaseConfigId), getSettings(scope.databaseConfigId)]);
		return { policies, settings, canManage: scope.canManage };
	});
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readPolicyJson(request);
	if (bad) return bad;
	return withPolicyScope(request, (scope) => createCustomPolicy(scope, body), 201);
}

export const GET = withRouteAccess("policies.read", GETHandler);
export const POST = withRouteAccess("policies.manage", withAudit(POSTHandler));
