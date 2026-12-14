import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, paramOf, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { journeyBadField, journeyCaller, journeyNotFound } from "@/lib/security/journey/http";
import { addJourneyComment, listJourneyComments, parseJourneyComment, recommendationOf } from "@/lib/security/journey/store";

export const dynamic = "force-dynamic";

// SHIELD: security journey — comments on one recommendation of the current environment.
// GET  every reader of the journey (risk.read), newest first.
// POST { body } those who manage the journey, and a monitoring provider's
//      staff member under a current grant (lib/managed/policy.ts lets this one
//      path through for them). The read key is the wrapper's, so the write
//      check is journeyCaller's "comment"; read-only licences refuse it.

async function GETHandler(request: Request, context: unknown) {
	const id = recommendationOf(await paramOf(context, "id"));
	if (!id) return journeyNotFound();
	const [denied, caller] = await journeyCaller(request);
	if (denied) return denied;
	return Response.json({ comments: await listJourneyComments(caller.env, id) }, { headers: NO_STORE });
}

async function POSTHandler(request: Request, context: unknown) {
	const id = recommendationOf(await paramOf(context, "id"));
	if (!id) return journeyNotFound();
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parseJourneyComment(parsed.body);
	if (!body.ok) return journeyBadField("body");
	const [denied, caller] = await journeyCaller(request, "comment");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const { getCurrentUser } = await import("@/lib/session");
	const user = await getCurrentUser().catch(() => null);
	const name = user?.name?.trim() || user?.email || getMessage().SJ_UNNAMED_AUTHOR;
	const comment = await addJourneyComment(caller.env, id, { userId: caller.userId, name, providerKey: caller.providerKey }, body.value);
	await recordAuditEvent({
		action: "security.journey.comment",
		category: "change",
		targetType: "security_journey_recommendation",
		targetId: id,
		metadata: { tenantId: caller.env.databaseConfigId, projectId: caller.env.projectId, commentId: comment.id, provider: caller.providerKey ?? undefined },
	});
	return Response.json({ comment }, { status: 201, headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("risk.read", GETHandler);
export const POST = withLicensedChange(withCurrentOrganisationPermission("risk.read", POSTHandler));
