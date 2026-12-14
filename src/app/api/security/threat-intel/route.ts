import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { securityCaller } from "@/lib/security/automation/http";
import { threatIntelOverview } from "@/lib/security/threat-intel/store";

export const dynamic = "force-dynamic";

// SHIELD: threat intel (Security → Respond → Threat intel).
// GET /api/security/threat-intel  the environment's feeds (never a
//     credential, only whether one is set), the built-in free feeds and their
//     licences, counts, and the latest matches.

async function GETHandler(request: Request) {
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	return Response.json(await threatIntelOverview(caller.env.databaseConfigId, caller.canManage), { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
