import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { changeReview, getReview, nextReviewSteps, organisationMembers, parseReviewChange } from "@/lib/platform/governance/management-system";
import { isRecordId } from "@/lib/platform/governance/management-system/types";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one management review.
//
// GET   /api/governance/management-reviews/<id> — the review, its decisions
//   and actions, the step it can take next and its input pack: the one kept
//   at sign-off, or generated now from the platform's records for its period.
//   Auditors may read it (lib/auditor/policy.ts).
// PATCH /api/governance/management-reviews/<id> —
//   { action: "update", ...details, issuesChanges?, interestedParties?, improvementOpportunities? };
//   { action: "hold" } draft → held (the meeting's day has come, someone attended);
//   { action: "sign_off" } held → signed off: records who and when and keeps the input pack;
//   { action: "add_action", category?, description, owner, dueDate };
//   { action: "update_action", actionId, ...fields, status? };
//   { action: "remove_action", actionId };
//   { action: "raise_finding", actionId, severity?, dueDate? } — a finding (source management review), once.
//   A signed-off review changes no more, except its actions' status (409 otherwise).
//
// Both act on the caller's own database config: a review in another one is
// not found. A config id in the body is ignored.

type Context = { params?: { id?: string } };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.MS_INVALID_ID }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const review = await getReview(tenantId, id);
		if (!review) return Response.json({ err: m.REVIEW_NOT_FOUND }, { status: 404 });
		const principal = await currentPrincipal(request);
		const canManage = !!principal && allows(principal.permissions, "compliance.reviews.manage");
		return Response.json({ data: { review, nextSteps: nextReviewSteps(review.status), canManage, members: canManage ? await organisationMembers(tenantId) : [] } });
	} catch (err) {
		consoleLog(`Management review could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.MS_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseReviewChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	const action = `management_reviews.${change.action}`;
	const tenantId = session.databaseConfigId;
	try {
		const [refusal, saved] = await changeReview(tenantId, id, change, session.userId);
		if (refusal || !saved) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		if (saved.changed.length || saved.before.status !== saved.after.status) {
			// The step, the statuses, the names of the fields set and ids. Never
			// the text recorded (title, notes, names, action descriptions or
			// owners): it may name a person, and the audit log outlives it.
			await recordAuditEvent({
				action,
				category: "change",
				targetType: "management_review",
				targetId: id,
				metadata: {
					tenantId,
					status: saved.after.status,
					previousStatus: saved.before.status,
					changed: saved.changed.join(","),
					actionId: saved.actionId ?? "",
					actionStatus: saved.actionStatus ?? "",
					findingId: saved.finding?.id ?? "",
					actions: saved.after.actionCounts.total,
				},
			});
		}
		if (saved.finding) {
			await recordAuditEvent({
				action: "findings.create",
				category: "change",
				targetType: "compliance_finding",
				targetId: saved.finding.id,
				metadata: { tenantId, source: saved.finding.source, sourceRecordId: id, severity: saved.finding.severity, status: saved.finding.status, dueDate: saved.finding.dueDate, hasOwner: !!saved.finding.owner },
			});
		}
		return Response.json({ data: { review: saved.after, changed: saved.changed, ...(saved.finding ? { finding: saved.finding } : {}) } });
	} catch (err) {
		consoleLog(`Management review could not be changed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({ action, category: "change", targetType: "management_review", targetId: id, metadata: { tenantId, outcome: "error" } }).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("compliance.reviews.manage", PATCHHandler, { requireDbConfig: true }));
