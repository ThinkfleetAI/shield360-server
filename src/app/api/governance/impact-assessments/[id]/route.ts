import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { changeAssessment, getAssessment, parseAssessmentChange } from "@/lib/platform/governance/impact";
import { liveReaders } from "@/lib/platform/governance/impact/sources";
import { isAssessmentId } from "@/lib/platform/governance/impact/types";
import { isAuditorPrincipal, userNames } from "@/lib/platform/governance/user-names";
import { mayApprove, missingSections, nextActions } from "@/lib/platform/governance/impact/workflow";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one AI system impact assessment.
//
// GET   /api/governance/impact-assessments/<id> — the version with its facts,
//   its judgements, every step taken (who, when, from which status to which),
//   the asset's other versions, the steps it can take next, what is missing
//   before it can be submitted, and whether the caller may approve it.
//   Auditors may read it (lib/auditor/policy.ts).
// PATCH /api/governance/impact-assessments/<id> — { action: "update",
//   ...sections } to change the judgements, { action: "refresh_facts",
//   periodDays? } to read the facts again, or a step: submit, return, or
//   approve { nextReviewDate, createRisks? }. The author or submitter cannot
//   approve (403); an illegal step is refused (409).
//
// Both act on the caller's own database config: an assessment in another one
// is not found. A config id, or a different id, in the body is ignored.

type Context = { params?: { id?: string } };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isAssessmentId(id)) return Response.json({ err: m.IMPACT_INVALID_ID }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const assessment = await getAssessment(tenantId, id);
		if (!assessment) return Response.json({ err: m.IMPACT_NOT_FOUND }, { status: 404 });
		const principal = await currentPrincipal(request);
		const canManage = !!principal && allows(principal.permissions, "compliance.impact.manage");
		const canApprove = canManage && !!principal?.userId && mayApprove(assessment, principal.userId);
		// SHIELD: each step's actor by name (none for an Auditor), and the risks and findings linked to the asset now,
		// beside the facts frozen at approval. A failed read leaves either out.
		const [names, linkedNow] = await Promise.all([
			userNames([assessment.approvedByUserId, assessment.submittedByUserId, ...assessment.events.map((e) => e.actorUserId)], { auditor: isAuditorPrincipal(principal) }),
			liveReaders.risks(tenantId, assessment.assetKey).catch(() => null),
		]);
		return Response.json({ data: { assessment, nextActions: nextActions(assessment.status), missing: missingSections(assessment), canManage, canApprove, names, linkedNow } });
	} catch (err) {
		consoleLog(`Impact assessment could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isAssessmentId(id)) return Response.json({ err: m.IMPACT_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseAssessmentChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	const action = `impact_assessments.${change.action}`;
	try {
		const [refusal, saved] = await changeAssessment(session.databaseConfigId, id, change, session.userId);
		if (refusal || !saved) {
			// A refused self-approval is worth knowing about.
			if (refusal?.status === 403) {
				await recordAuditEvent({ action, category: "change", targetType: "impact_assessment", targetId: id, metadata: { tenantId: session.databaseConfigId, outcome: "refused", reason: "self_approval" } }).catch(() => undefined);
			}
			return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		}
		if (saved.changed.length || saved.before.status !== saved.after.status) {
			// The step, the statuses, the names of the fields set and what
			// approving changed elsewhere. Never the text recorded: it may name a
			// person, and the audit log outlives it.
			await recordAuditEvent({
				action,
				category: "change",
				targetType: "impact_assessment",
				targetId: id,
				metadata: {
					tenantId: session.databaseConfigId,
					assetKey: saved.after.assetKey,
					version: saved.after.version,
					status: saved.after.status,
					previousStatus: saved.before.status,
					changed: saved.changed.join(","),
					residualRisk: saved.after.residualRisk ?? "",
					decision: saved.after.decision ?? "",
					nextReviewDate: saved.after.nextReviewDate ?? "",
					...(saved.effects
						? {
								inventoryRiskRating: saved.effects.inventory?.after ?? "",
								previousInventoryRiskRating: saved.effects.inventory?.before ?? "",
								risksCreated: saved.effects.risksCreated.join(","),
								superseded: saved.effects.superseded.join(","),
								effectsFailed: saved.effects.failed.join(","),
							}
						: {}),
				},
			});
			// The inventory change approving made, recorded as the inventory records its own.
			if (saved.effects?.inventory?.recorded) {
				await recordAuditEvent({
					action: "inventory.asset.update",
					category: "change",
					targetType: "ai_inventory_asset",
					targetId: saved.after.assetKey,
					metadata: {
						tenantId: session.databaseConfigId,
						changed: ["riskRating", "riskRationale", "reviewedAt"],
						riskRating: saved.effects.inventory.after,
						previousRiskRating: saved.effects.inventory.before,
						via: "impact_assessment",
						assessmentId: id,
					},
				});
			}
		}
		return Response.json({ data: { assessment: saved.after, changed: saved.changed, effects: saved.effects } });
	} catch (err) {
		consoleLog(`Impact assessment could not be changed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action,
			category: "change",
			targetType: "impact_assessment",
			targetId: id,
			metadata: { tenantId: session.databaseConfigId, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("compliance.impact.manage", PATCHHandler, { requireDbConfig: true }));
