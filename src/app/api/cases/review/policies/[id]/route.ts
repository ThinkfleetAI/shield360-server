import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseSamplingPolicy } from "@/lib/platform/cases/input";
import { deletePolicy, readPolicyInput, updatePolicy } from "@/lib/platform/cases/review";
import { auditCase, failed } from "@/lib/platform/cases/routes";
import { isRecordId } from "@/lib/platform/cases/types";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one review sampling policy.
//
// PATCH  /api/cases/review/policies/<id> — change it (fields left out keep
//   their values).
// DELETE /api/cases/review/policies/<id> — remove it; its items and their
//   reviews stay.

type Context = { params?: { id?: string } };

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const base = await readPolicyInput(session.databaseConfigId, id);
		if (!base) return Response.json({ err: m.REVIEW_POLICY_NOT_FOUND }, { status: 404 });
		const [parseErr, input] = parseSamplingPolicy(parsed.data, base);
		if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
		const [refusal, policy] = await updatePolicy(session.databaseConfigId, id, input, session.userId);
		if (refusal || !policy) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		await auditCase("cases.sampling.update", "review_sampling_policy", id, { tenantId: session.databaseConfigId, source: policy.source, rate: policy.ratePerTenThousand, enabled: policy.enabled });
		return Response.json({ data: { policy } });
	} catch (err) {
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

async function DELETEHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		if (!(await deletePolicy(session.databaseConfigId, id))) return Response.json({ err: m.REVIEW_POLICY_NOT_FOUND }, { status: 404 });
		await auditCase("cases.sampling.delete", "review_sampling_policy", id, { tenantId: session.databaseConfigId });
		return Response.json({ data: { id } });
	} catch (err) {
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const PATCH = withResolvedParams(withRouteAccess("cases.configure", PATCHHandler, { requireDbConfig: true }));
export const DELETE = withResolvedParams(withRouteAccess("cases.configure", DELETEHandler, { requireDbConfig: true }));
