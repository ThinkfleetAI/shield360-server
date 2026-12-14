import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { deleteRecord, getRecord, stepValidation, updateRecord } from "@/lib/platform/governance/model-testing";
import { parseChange } from "@/lib/platform/governance/model-testing/input";
import { NO_STORE, failed, readContext } from "@/lib/platform/governance/model-testing/route";
import { isRecordId, isRegister, type ValidationView } from "@/lib/platform/governance/model-testing/types";
import { maySignOff, missingFields, nextActions } from "@/lib/platform/governance/model-testing/workflow";
import { userNames } from "@/lib/platform/governance/user-names";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: model testing and oversight — one record.
//
// GET    /api/governance/model-testing/<register>/<id>
//   The record; for a validation also the steps it can take next, what is
//   missing before it can be submitted, whether the caller may sign it off,
//   and the names of who created, submitted and signed it off.
// PATCH  /api/governance/model-testing/<register>/<id>
//   { …fields } changes it (a validation only while a draft); for a
//   validation { action: "submit" | "return" | "sign_off", notes? } takes a
//   step. Whoever created or submitted a validation cannot sign it off (403).
// DELETE /api/governance/model-testing/<register>/<id>
//   A record made in error: a validation only while a draft, a material
//   change only while unresolved.
//
// In the caller's own database config: a record in another one is not found.

type Params = { register?: string; id?: string };
type Context = { params?: Params | Promise<Params> };

async function target(context: Context): Promise<[Response, null] | [null, { register: Parameters<typeof getRecord>[1]; id: string }]> {
	const m = getMessage();
	const params = (await context?.params) ?? {};
	if (!isRegister(params.register)) return [Response.json({ err: m.MODEL_TESTING_INVALID_REGISTER }, { status: 404 }), null];
	if (!isRecordId(params.id)) return [Response.json({ err: m.MODEL_TESTING_INVALID_ID }, { status: 400 }), null];
	return [null, { register: params.register, id: params.id }];
}

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const [bad, t] = await target(context);
	if (bad) return bad;
	const ctx = await readContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const record = await getRecord(ctx.tenantId, t.register, t.id);
		if (!record) return Response.json({ err: m.MODEL_TESTING_NOT_FOUND }, { status: 404 });
		if (t.register !== "validations") return Response.json({ data: { record, canManage: ctx.canManage } }, { headers: NO_STORE });
		const v = record as ValidationView;
		const names = await userNames([v.createdByUserId, v.submittedByUserId, v.signedOffByUserId], { auditor: ctx.auditor });
		return Response.json(
			{
				data: {
					record,
					canManage: ctx.canManage,
					nextActions: nextActions(v.status),
					missing: missingFields(v),
					canSignOff: ctx.canManage && !!ctx.userId && maySignOff(v, ctx.userId),
					names,
				},
			},
			{ headers: NO_STORE }
		);
	} catch (err) {
		return failed("the record could not be read", err);
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const [bad, t] = await target(context);
	if (bad) return bad;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, change] = parseChange(t.register, parsed.data);
	if (err || !change) return Response.json({ err }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		if (change.action === "update") {
			const [refusal, saved] = await updateRecord(session.databaseConfigId, t.register, t.id, change.fields, session.userId);
			if (refusal || !saved) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
			return Response.json({ data: { record: saved.after, changed: saved.changed } }, { headers: NO_STORE });
		}
		const [refusal, step] = await stepValidation(session.databaseConfigId, t.id, change.action, change.notes, session.userId);
		const action = `model_testing.validation.${change.action}`;
		if (refusal || !step) {
			// A refused self sign-off is worth knowing about.
			if (refusal?.status === 403) {
				await recordAuditEvent({ action, category: "change", targetType: "model_validation", targetId: t.id, metadata: { tenantId: session.databaseConfigId, outcome: "refused", reason: "self_sign_off" } }).catch(() => undefined);
			}
			return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		}
		// The step, the statuses and what it covered. Never the text recorded.
		await recordAuditEvent({
			action,
			category: "change",
			targetType: "model_validation",
			targetId: t.id,
			metadata: {
				tenantId: session.databaseConfigId,
				assetKey: step.after.assetKey,
				status: step.after.status,
				previousStatus: step.before.status,
				kind: step.after.kind,
				decision: step.after.decision ?? "",
				independent: step.after.independent,
				resolvedChanges: step.resolvedChanges.join(","),
			},
		}).catch(() => undefined);
		return Response.json({ data: { record: step.after, resolvedChanges: step.resolvedChanges } }, { headers: NO_STORE });
	} catch (error) {
		return failed("the record could not be changed", error);
	}
}

async function DELETEHandler(_request: Request, context: Context) {
	const m = getMessage();
	const [bad, t] = await target(context);
	if (bad) return bad;
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refusal, record] = await deleteRecord(session.databaseConfigId, t.register, t.id);
		if (refusal || !record) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		return Response.json({ data: { id: record.id } }, { headers: NO_STORE });
	} catch (error) {
		return failed("the record could not be deleted", error);
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withAudit(withRouteAccess("compliance.impact.manage", PATCHHandler, { requireDbConfig: true })));
export const DELETE = withResolvedParams(withAudit(withRouteAccess("compliance.impact.manage", DELETEHandler, { requireDbConfig: true })));
