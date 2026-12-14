import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readPolicyJson, routeParam, withPolicyScope } from "@/lib/platform/sequence-policies/scope";
import { deleteCustomPolicy, updatePolicy } from "@/lib/platform/sequence-policies/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one sequence policy of the caller's current config, by key.
//
// PATCH  — a built-in takes { enabled, mode }; the organisation's own policy
//          takes any of its fields, its rule compiled again on the server.
// DELETE — the organisation's own policies only.

async function PATCHHandler(request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }) {
	const [bad, body] = await readPolicyJson(request);
	if (bad) return bad;
	const key = (await routeParam(context, "key")) || "";
	return withPolicyScope(request, (scope) => updatePolicy(scope, key, body));
}

async function DELETEHandler(request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }) {
	const key = (await routeParam(context, "key")) || "";
	return withPolicyScope(request, (scope) => deleteCustomPolicy(scope, key));
}

export const PATCH = withResolvedParams(withRouteAccess("policies.manage", withAudit(PATCHHandler)));
export const DELETE = withResolvedParams(withRouteAccess("policies.manage", withAudit(DELETEHandler)));
