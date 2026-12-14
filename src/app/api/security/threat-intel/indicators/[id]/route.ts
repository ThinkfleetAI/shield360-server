import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, paramOf } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, notFound, securityCaller } from "@/lib/security/automation/http";
import { deleteIndicator } from "@/lib/security/threat-intel/store";

export const dynamic = "force-dynamic";

const ID = /^[A-Za-z0-9_-]{1,64}$/;

// SHIELD: threat intel — DELETE removes one indicator (a feed's comes back
// with the feed's next refresh unless the feed drops it) and its matches.

async function DELETEHandler(request: Request, context: unknown) {
	const id = await paramOf(context, "id");
	if (!id || !ID.test(id)) return badField("id");
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	if (!(await deleteIndicator(caller.env.databaseConfigId, id))) return notFound();
	await recordAuditEvent({ action: "threat_intel.indicator.delete", targetType: "threat_intel_indicator", targetId: id, metadata: { tenantId: caller.env.databaseConfigId } }).catch(() => undefined);
	return Response.json({ deleted: true }, { headers: NO_STORE });
}

export const DELETE = withAudit(withCurrentOrganisationPermission("policies.manage", DELETEHandler));
