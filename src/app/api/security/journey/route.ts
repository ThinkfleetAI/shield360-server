import getMessage from "@/constants/messages";
import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { journeyCaller } from "@/lib/security/journey/http";
import { assignableMembers, readSecurityJourney } from "@/lib/security/journey/read";
import type { SecurityJourneyView } from "@/lib/security/journey/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: security journey — GET /api/security/journey
//
// The current environment's maturity tier, scores, milestones and every
// recommendation, each checked now against what the environment runs, with
// people's dismissals, assignments and comment counts. The environment is the
// caller's current one, checked to belong to their organisation; nothing in
// the request names one. Members to assign to only for those who may assign.

async function GETHandler(request: Request) {
	const [denied, caller] = await journeyCaller(request);
	if (denied) return denied;
	try {
		const [journey, members] = await Promise.all([readSecurityJourney(caller.env), caller.canManage ? assignableMembers(caller.organisationId) : Promise.resolve([])]);
		const view: SecurityJourneyView = { ...journey, canManage: caller.canManage, canComment: caller.canComment, members };
		return Response.json(view, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Security journey failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: getMessage().SJ_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withCurrentOrganisationPermission("risk.read", GETHandler);
