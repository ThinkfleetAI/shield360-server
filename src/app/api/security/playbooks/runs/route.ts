import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { isRunStatus, PLAYBOOK_ID } from "@/lib/security/playbooks/shared";
import { listRuns } from "@/lib/security/playbooks/store";

export const dynamic = "force-dynamic";

// SHIELD: SOAR playbooks — GET the environment's latest runs (?playbookId=,
// ?status=), newest first, each with its steps' outcomes and timings.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const playbookId = params.get("playbookId") || undefined;
	if (playbookId && !PLAYBOOK_ID.test(playbookId)) return badField("playbookId");
	const status = params.get("status") || undefined;
	if (status && !isRunStatus(status)) return badField("status");
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	return Response.json(await listRuns(caller, { playbookId, status }), { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
