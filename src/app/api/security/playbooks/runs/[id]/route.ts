import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, paramOf, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, notFound, securityCaller } from "@/lib/security/automation/http";
import { PLAYBOOK_ID, PLAYBOOK_LIMITS } from "@/lib/security/playbooks/shared";
import { decideRun, getRun } from "@/lib/security/playbooks/store";

export const dynamic = "force-dynamic";

// SHIELD: SOAR playbooks — GET one run with its step detail; POST
// { decision: "approve" | "deny", comment? } decides the approval step it
// waits on (policies.approve, the change-control approver's permission).

async function GETHandler(request: Request, context: unknown) {
	const id = await paramOf(context, "id");
	if (!id || !PLAYBOOK_ID.test(id)) return badField("id");
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	const run = await getRun(caller, id);
	return run ? Response.json(run, { headers: NO_STORE }) : notFound();
}

async function POSTHandler(request: Request, context: unknown) {
	const id = await paramOf(context, "id");
	if (!id || !PLAYBOOK_ID.test(id)) return badField("id");
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) return malformed();
	if (body.decision !== "approve" && body.decision !== "deny") return badField("decision");
	const comment = body.comment === undefined || body.comment === null ? "" : body.comment;
	if (typeof comment !== "string" || comment.length > PLAYBOOK_LIMITS.comment) return badField("comment");
	const [denied, caller] = await securityCaller(request, "approve");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const result = await decideRun(caller, id, body.decision, comment.trim());
	if ("err" in result) return Response.json(result, { status: result.status, headers: NO_STORE });
	return Response.json(result, { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("policies.approve", POSTHandler));
