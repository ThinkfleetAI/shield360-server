import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, paramOf, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { journeyBadField, journeyCaller, journeyNotFound } from "@/lib/security/journey/http";
import { applyJourneyAction, isAssignableMember, parseJourneyAction, recommendationOf } from "@/lib/security/journey/store";

export const dynamic = "force-dynamic";

// SHIELD: security journey — POST /api/security/journey/[id]
//   { action: "dismiss", reason } | { action: "restore" } | { action: "assign", userId } | { action: "unassign" }
//
// A person's decision on one recommendation of the current environment.
// policies.manage; never an Auditor or a provider's staff. A dismissal needs a
// reason; an assignee must be a member of the organisation. Audited.

async function POSTHandler(request: Request, context: unknown) {
	const id = recommendationOf(await paramOf(context, "id"));
	if (!id) return journeyNotFound();
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const change = parseJourneyAction(parsed.body);
	if (!change.ok) return journeyBadField(change.field);
	const [denied, caller] = await journeyCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	if (change.value.action === "assign" && !(await isAssignableMember(caller.organisationId, change.value.userId))) return journeyBadField("userId");
	await applyJourneyAction(caller.env, id, change.value, caller.userId);
	await recordAuditEvent({
		action: `security.journey.${change.value.action}`,
		category: "change",
		targetType: "security_journey_recommendation",
		targetId: id,
		metadata: {
			tenantId: caller.env.databaseConfigId,
			projectId: caller.env.projectId,
			...(change.value.action === "assign" ? { assigneeUserId: change.value.userId } : {}),
			...(change.value.action === "dismiss" ? { reasonLength: change.value.reason.length } : {}),
		},
	});
	return Response.json({ ok: true }, { headers: NO_STORE });
}

export const POST = withCurrentOrganisationPermission("policies.manage", POSTHandler);
