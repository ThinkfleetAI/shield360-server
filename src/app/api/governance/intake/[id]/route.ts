import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { changeAsRequester, getIntake, isIntakeId, nextActions, parseRequesterChange, readRiskView, suggestedExpiry } from "@/lib/platform/governance/intake";
import { alertSubmitted } from "@/lib/platform/governance/intake/alerts";
import { mayAnswerScreening } from "@/lib/platform/governance/intake/types";
import { intakeCaller, userNames } from "@/lib/platform/governance/intake/caller";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one AI request.
//
// GET   /api/governance/intake/<id> — the request, every step taken (who,
//   when, from which status to which), the steps the caller may take next,
//   and, for reviewers and those who read the compliance views, the risk view
//   pre-filled from what Shield360 observed (counts only). Someone who may
//   only read their own requests gets 404 for anyone else's. Auditors may
//   read it (lib/auditor/policy.ts).
// PATCH /api/governance/intake/<id> — the requester's own steps:
//   { action: "update", ...details } while it waits, { action: "respond",
//   answer } to a reviewer's question, or { action: "withdraw" }.
//
// Both act on the caller's own database config: a request in another one is
// not found. A config id, or a different id, in the body is ignored.

type Context = { params?: { id?: string } };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isIntakeId(id)) return Response.json({ err: m.INTAKE_INVALID_ID }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const caller = await intakeCaller(request, null);
		if (!caller) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
		const detail = await getIntake(tenantId, id);
		if (!detail || (!caller.readsAll && detail.requesterUserId !== caller.userId)) return Response.json({ err: m.INTAKE_NOT_FOUND }, { status: 404 });
		const riskView = caller.readsAll ? await readRiskView(tenantId, detail).catch(() => null) : null;
		const names = await userNames([detail.requesterUserId, detail.reviewerUserId, ...detail.events.map((e) => e.actorUserId)], caller);
		return Response.json({
			data: {
				request: detail,
				nextActions: caller.auditor ? [] : nextActions(detail.status, detail.requesterUserId, caller),
				riskView,
				names,
				suggestedExpiry: suggestedExpiry(detail.requestedDays, new Date()),
				canReview: caller.canReview,
				own: detail.requesterUserId === caller.userId,
				// SHIELD: EU AI Act Art. 5 — the requester may answer a held request's screening, in review too.
				answerScreening: !caller.auditor && mayAnswerScreening(detail, caller.userId),
			},
		});
	} catch (err) {
		consoleLog(`AI request could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isIntakeId(id)) return Response.json({ err: m.INTAKE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseRequesterChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	const action = `intake.${change.action}`;
	try {
		const caller = await intakeCaller(request, session.userId);
		if (!caller) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
		const [refusal, saved] = await changeAsRequester(session.databaseConfigId, id, change, caller);
		if (refusal || !saved) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		if (saved.changed.length || saved.before.status !== saved.after.status) {
			// The step, the statuses and the names of the fields set; never the text.
			await recordAuditEvent({
				action,
				category: "change",
				targetType: "ai_intake_request",
				targetId: id,
				metadata: { tenantId: session.databaseConfigId, status: saved.after.status, previousStatus: saved.before.status, changed: saved.changed.join(",") },
			});
		}
		// An answer sends it back to the reviewers.
		// SHIELD: so does answering the screening a request was held for (EU AI Act Art. 5).
		if (change.action === "respond" || (saved.changed.includes("prohibitedScreening") && !saved.before.prohibitedScreening)) await alertSubmitted(session.databaseConfigId, saved.after);
		return Response.json({ data: { request: saved.after, changed: saved.changed } });
	} catch (err) {
		consoleLog(`AI request could not be changed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({ action, category: "change", targetType: "ai_intake_request", targetId: id, metadata: { tenantId: session.databaseConfigId, outcome: "error" } }).catch(
			() => undefined
		);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("intake.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("intake.submit", PATCHHandler, { requireDbConfig: true }));
