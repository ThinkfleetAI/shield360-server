import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { readPolicyJson, withPolicyScope, PolicyError } from "@/lib/platform/sequence-policies/scope";
import { getSettings, parseFixtures, validatePolicy } from "@/lib/platform/sequence-policies/store";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/sequence-policies/validate — compile a rule and run its
// fixtures without saving anything, for the editor. { source, fixtures }.

async function POSTHandler(request: Request) {
	const [bad, body] = await readPolicyJson(request);
	if (bad) return bad;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	}
	const input = body as Record<string, unknown>;
	return withPolicyScope(request, async (scope) => {
		const [err, fixtures] = parseFixtures(input.fixtures);
		if (err || !fixtures) throw new PolicyError(err || getMessage().SEQUENCE_INVALID_FIXTURES, 400);
		const { allowedDomains } = await getSettings(scope.databaseConfigId);
		return validatePolicy(input.source, fixtures, allowedDomains);
	});
}

export const POST = withRouteAccess("policies.manage", POSTHandler);
