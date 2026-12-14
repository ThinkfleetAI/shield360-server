import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { getIntake, isIntakeId, parseReviewStep, reviewIntake } from "@/lib/platform/governance/intake";
import { alertDecided } from "@/lib/platform/governance/intake/alerts";
import { intakeCaller } from "@/lib/platform/governance/intake/caller";
import { notifyScreeningNeeded } from "@/lib/platform/governance/intake/screening";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/governance/intake/<id>/review — a reviewer's step on one
// AI request: { action: "start_review" }, { action: "request_info", question },
// { action: "approve", riskRating, owner, conditions?, expiresOn, raiseRisk? }
// or { action: "reject", reason }. Needs intake.manage, and is refused to the
// person who made the request (separation of duties). An illegal step is
// refused (409).
//
// Approving or rejecting takes effect: the inventory records the decision
// and, for a model, the approved list gains it where that changes nothing
// else; a high rating may raise a risk. Each effect is audited on its own,
// with codes, never the text people typed.

type Context = { params?: { id?: string } };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isIntakeId(id)) return Response.json({ err: m.INTAKE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, step] = parseReviewStep(parsed.data);
	if (parseErr || !step) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	const action = `intake.${step.action}`;
	const tenantId = session.databaseConfigId;
	try {
		const caller = await intakeCaller(request, session.userId);
		if (!caller) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
		const [refusal, saved] = await reviewIntake(tenantId, id, step, caller);
		if (refusal || !saved) {
			// A reviewer trying to decide their own request is worth a record.
			if (refusal?.status === 403) {
				await recordAuditEvent({ action, category: "change", targetType: "ai_intake_request", targetId: id, metadata: { tenantId, outcome: "refused", reason: "separation_of_duties" } }).catch(
					() => undefined
				);
			}
			// SHIELD: EU AI Act Art. 5 — approval held for the screening: ask the requester (again) to answer it.
			if (refusal?.err === m.INTAKE_SCREENING_MISSING) {
				const held = await getIntake(tenantId, id).catch(() => null);
				if (held) await notifyScreeningNeeded(tenantId, held);
			}
			return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		}
		await recordAuditEvent({
			action,
			category: "change",
			targetType: "ai_intake_request",
			targetId: id,
			metadata: {
				tenantId,
				status: saved.after.status,
				previousStatus: saved.before.status,
				changed: saved.changed.join(","),
				riskRating: saved.after.riskRating ?? "",
				decisionExpiresAt: saved.after.decisionExpiresAt ?? "",
				assetType: saved.after.assetType,
				assetKey: saved.after.assetKey ?? "",
			},
		});
		for (const effect of saved.decision?.effects ?? []) {
			await recordAuditEvent({
				action: `intake.effect.${effect.kind}`,
				category: "change",
				targetType: effect.kind === "risk" ? "ai_risk" : effect.kind === "inventory" ? "ai_inventory_asset" : "approved_models_policy",
				targetId: effect.kind === "risk" ? (saved.decision?.riskId ?? undefined) : effect.kind === "inventory" ? (saved.decision?.assetKey ?? undefined) : tenantId,
				metadata: { tenantId, requestId: id, decision: saved.after.status, outcome: effect.outcome, code: effect.code },
			});
		}
		if (saved.after.status === "approved" || saved.after.status === "rejected") await alertDecided(tenantId, saved.after);
		return Response.json({ data: { request: saved.after, effects: saved.decision?.effects ?? [] } });
	} catch (err) {
		consoleLog(`AI request could not be reviewed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({ action, category: "change", targetType: "ai_intake_request", targetId: id, metadata: { tenantId, outcome: "error" } }).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const POST = withResolvedParams(withRouteAccess("intake.manage", POSTHandler, { requireDbConfig: true }));
