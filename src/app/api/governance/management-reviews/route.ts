import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { createReview, listReviews, organisationMembers, parseReviewCreate, readSettings } from "@/lib/platform/governance/management-system";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: management reviews (ISO/IEC 42001 clause 9.3).
//
// GET  /api/governance/management-reviews
//   The environment's reviews, latest meeting first, with their action
//   counts; the settings (review interval, when the next review is due); and,
//   for a role that may change them, the organisation's members for the
//   forms. Auditors may read it (lib/auditor/policy.ts).
// POST /api/governance/management-reviews
//   { title, periodFrom, periodTo, meetingDate, attendeeUserIds?,
//     externalAttendees? } — a draft review of a period (at most 366 days).
//
// Both act on the caller's own database config; a config id in the request
// is ignored. Creating one needs a signed-in user, not an API key.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const now = new Date();
		const [reviews, settings, principal] = await Promise.all([listReviews(tenantId, now), readSettings(tenantId, now), currentPrincipal(request)]);
		const canManage = !!principal && allows(principal.permissions, "compliance.reviews.manage");
		return Response.json({ data: { reviews, settings, canManage, members: canManage ? await organisationMembers(tenantId) : [] } });
	} catch (err) {
		consoleLog(`Management reviews could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseReviewCreate(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const [refusal, review] = await createReview(session.databaseConfigId, input, session.userId);
		if (refusal || !review) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		// Ids, dates and counts. Not the title or the external names.
		await recordAuditEvent({
			action: "management_reviews.create",
			category: "change",
			targetType: "management_review",
			targetId: review.id,
			metadata: {
				tenantId: session.databaseConfigId,
				status: review.status,
				periodFrom: review.periodFrom,
				periodTo: review.periodTo,
				meetingDate: review.meetingDate,
				attendees: review.attendeeUserIds.length,
				externalAttendees: review.externalAttendees.length,
			},
		});
		return Response.json({ data: { review } }, { status: 201 });
	} catch (err) {
		consoleLog(`Management review could not be created: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action: "management_reviews.create",
			category: "change",
			targetType: "management_review",
			metadata: { tenantId: session.databaseConfigId, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("compliance.reviews.manage", POSTHandler, { requireDbConfig: true });
