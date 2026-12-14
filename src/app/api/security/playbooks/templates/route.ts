import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { parseTemplateRequest } from "@/lib/security/playbooks/library";
import { createFromTemplate } from "@/lib/security/playbooks/store";

export const dynamic = "force-dynamic";

// SHIELD: best-practice playbooks (Security → Respond → Playbooks → Best practices).
// POST /api/security/playbooks/templates  { key, playbook?, channelId?, ticketChannelId? }
//      adds a playbook from the library to the caller's current environment:
//      the same permission and checks as a new playbook, 400 for malformed
//      JSON, an unknown key or an invalid playbook, 409 (naming the first)
//      when the environment already has one from this template.

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const m = getMessage();
	const req = parseTemplateRequest(parsed.body, (key) => ({ name: m.PB_TEMPLATES[key]?.name ?? key, description: m.PB_TEMPLATES[key]?.description ?? "" }));
	if (!req.ok) return badField(req.field, req.step);
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const result = await createFromTemplate(caller, req.template, req.input);
	if ("err" in result) return Response.json(result, { status: result.status, headers: NO_STORE });
	return Response.json(result, { status: 201, headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("policies.manage", POSTHandler));
