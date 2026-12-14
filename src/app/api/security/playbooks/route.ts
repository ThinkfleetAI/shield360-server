import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { parsePlaybookInput } from "@/lib/security/playbooks/shared";
import { createPlaybook, listPlaybooks } from "@/lib/security/playbooks/store";

export const dynamic = "force-dynamic";

// SHIELD: SOAR playbooks (Security → Respond → Playbooks).
// GET  /api/security/playbooks  the environment's playbooks, the templates,
//      the organisation's alert channels, counts and the auto-containment setting.
// POST /api/security/playbooks  a new playbook: 400 naming the first bad field
//      or step (a destructive step with no approval before it is refused).

async function GETHandler(request: Request) {
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	return Response.json(await listPlaybooks(caller), { headers: NO_STORE });
}

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const input = parsePlaybookInput(parsed.body);
	if (!input.ok) return badField(input.field, input.step);
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const result = await createPlaybook(caller, input.value);
	if ("err" in result) return Response.json(result, { status: result.status, headers: NO_STORE });
	return Response.json(result, { status: 201, headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("policies.manage", POSTHandler));
