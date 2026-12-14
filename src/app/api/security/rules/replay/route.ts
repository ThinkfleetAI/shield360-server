import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { problemResponse, rulesCaller, unknownManagedRule } from "@/lib/security/rules/http";
import { parseRule } from "@/lib/security/rules/model";
import { replayRule } from "@/lib/security/waf-tuning/service";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — POST /api/security/rules/replay { rule }: what one
// draft rule would have done over the last 24 hours ("would have blocked N
// attacks and M likely real users"). Reads traffic; writes nothing.

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) return malformed();
	const rule = parseRule(body.rule);
	if (!rule.ok) return problemResponse(0, rule.problem);
	const unknown = unknownManagedRule({ rules: [rule.rule], groups: { packs: {}, crawlerVerify: null } });
	if (unknown) return unknown;
	const [denied, caller] = await rulesCaller(request, false);
	if (denied) return denied;
	const replay = await replayRule({ organisationId: caller.organisationId, databaseConfigId: caller.env.databaseConfigId }, rule.rule);
	return Response.json({ replay }, { headers: NO_STORE });
}

export const POST = withCurrentOrganisationPermission("collector.read", POSTHandler);
