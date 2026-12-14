import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { saveSettings } from "@/lib/security/playbooks/store";

export const dynamic = "force-dynamic";

// SHIELD: SOAR playbooks — PUT { allowAutoContain } sets whether the
// organisation lets destructive steps marked automatic run without an
// approval step (off by default; never while change approval is on). Only an
// approver (policies.approve) may change it, as for AI auto-block.

async function PUTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) return malformed();
	if (typeof body.allowAutoContain !== "boolean") return badField("allowAutoContain");
	const [denied, caller] = await securityCaller(request, "approve");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	return Response.json(await saveSettings(caller, body.allowAutoContain), { headers: NO_STORE });
}

export const PUT = withAudit(withCurrentOrganisationPermission("policies.approve", PUTHandler));
