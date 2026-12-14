import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, paramOf, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { PLAYBOOK_ID } from "@/lib/security/playbooks/shared";
import { testPlaybook } from "@/lib/security/playbooks/store";

export const dynamic = "force-dynamic";

// SHIELD: SOAR playbooks — POST { alertId? } runs a playbook now as a dry
// run, against one of the environment's alerts or a sample: every step
// records what it would do and nothing acts.

async function POSTHandler(request: Request, context: unknown) {
	const id = await paramOf(context, "id");
	if (!id || !PLAYBOOK_ID.test(id)) return badField("id");
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body;
	if (body !== null && (typeof body !== "object" || Array.isArray(body))) return malformed();
	const alertId = (body as Record<string, unknown> | null)?.alertId;
	if (alertId !== undefined && alertId !== null && alertId !== "" && (typeof alertId !== "string" || !PLAYBOOK_ID.test(alertId))) return badField("alertId");
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const result = await testPlaybook(caller, id, typeof alertId === "string" && alertId ? alertId : null);
	if ("err" in result) return Response.json(result, { status: result.status, headers: NO_STORE });
	return Response.json(result, { headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("policies.manage", POSTHandler));
