import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { securityCaller } from "@/lib/security/automation/http";
import { threatIntelActivity } from "@/lib/security/threat-intel/activity";

export const dynamic = "force-dynamic";

// SHIELD: threat intel outcome-first — GET /api/security/threat-intel/matches
// "Seen in your traffic" for the caller's current environment: match counts
// for 24 hours, 7 and 30 days, the indicators matched with the detection each
// raised (what was involved, whether it was blocked), and how many indicators
// are checked. Reads rows the match pass wrote (never raw spans), cached
// briefly per environment; policies.read, like the rest of Threat intel.

async function GETHandler(request: Request) {
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	return Response.json(await threatIntelActivity(caller.env), { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
