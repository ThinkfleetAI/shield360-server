import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, paramOf, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, notFound, securityCaller } from "@/lib/security/automation/http";
import { parsePlaybookInput, PLAYBOOK_ID } from "@/lib/security/playbooks/shared";
import { deletePlaybook, updatePlaybook } from "@/lib/security/playbooks/store";

export const dynamic = "force-dynamic";

// SHIELD: SOAR playbooks — PUT replaces one playbook of the current
// environment (runs under way keep the steps they started with); DELETE
// removes it and its run history.

async function PUTHandler(request: Request, context: unknown) {
	const id = await paramOf(context, "id");
	if (!id || !PLAYBOOK_ID.test(id)) return badField("id");
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const input = parsePlaybookInput(parsed.body);
	if (!input.ok) return badField(input.field, input.step);
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const result = await updatePlaybook(caller, id, input.value);
	if ("err" in result) return Response.json(result, { status: result.status, headers: NO_STORE });
	return Response.json(result, { headers: NO_STORE });
}

async function DELETEHandler(request: Request, context: unknown) {
	const id = await paramOf(context, "id");
	if (!id || !PLAYBOOK_ID.test(id)) return badField("id");
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	if (!(await deletePlaybook(caller, id))) return notFound();
	return Response.json({ deleted: true }, { headers: NO_STORE });
}

export const PUT = withAudit(withCurrentOrganisationPermission("policies.manage", PUTHandler));
export const DELETE = withAudit(withCurrentOrganisationPermission("policies.manage", DELETEHandler));
