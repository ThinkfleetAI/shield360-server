import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { rulesCaller } from "@/lib/security/rules/http";
import { listVersions } from "@/lib/security/rules/store";

export const dynamic = "force-dynamic";

// SHIELD: security rules engine — GET /api/security/rules/versions: the rule
// set's versions, newest first, each with its diff from the one before it.

async function GETHandler(request: Request) {
	const [denied, caller] = await rulesCaller(request, false);
	if (denied) return denied;
	return Response.json({ versions: await listVersions(caller.env.databaseConfigId) }, { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
