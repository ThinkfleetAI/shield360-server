import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readPolicyJson, withPolicyScope } from "@/lib/platform/sequence-policies/scope";
import { updateSettings } from "@/lib/platform/sequence-policies/store";

export const dynamic = "force-dynamic";

// SHIELD: PUT /api/sequence-policies/settings — the destinations that do not
// count as outside (domains, or mcp:<server>), for the caller's current config.

async function PUTHandler(request: Request) {
	const [bad, body] = await readPolicyJson(request);
	if (bad) return bad;
	return withPolicyScope(request, (scope) => updateSettings(scope, body));
}

export const PUT = withRouteAccess("policies.manage", withAudit(PUTHandler));
