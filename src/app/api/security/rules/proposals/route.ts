import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { rulesCaller } from "@/lib/security/rules/http";
import { readProposals } from "@/lib/security/waf-tuning/service";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — GET /api/security/rules/proposals: suggested rule
// changes for the caller's environment (likely false positives to exclude,
// missing blocks, virtual patches), the most important replayed over the last
// 24 hours. Read-only and cached per environment; nothing is applied. A
// suggestion opens as a draft, saved only through PUT /api/security/rules by
// someone who may manage policies.

async function GETHandler(request: Request) {
	const [denied, caller] = await rulesCaller(request, false);
	if (denied) return denied;
	const view = await readProposals({ organisationId: caller.organisationId, databaseConfigId: caller.env.databaseConfigId }, { canReadRasp: caller.canReadRasp });
	return Response.json({ ...view, canManage: caller.canManage }, { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
