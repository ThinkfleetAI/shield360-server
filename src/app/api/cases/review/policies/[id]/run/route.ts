import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { samplePolicy } from "@/lib/platform/cases/review";
import { auditCase, failed } from "@/lib/platform/cases/routes";
import { isRecordId } from "@/lib/platform/cases/types";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/cases/review/policies/<id>/run — sample now, over the
// last day, instead of waiting for the daily run.

type Context = { params?: { id?: string } };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refusal, result] = await samplePolicy(session.databaseConfigId, id);
		if (refusal || !result) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		await auditCase("cases.sampling.run", "review_sampling_policy", id, { tenantId: session.databaseConfigId, sampled: result.sampled, created: result.created, contentStored: result.contentStored });
		return Response.json({ data: result });
	} catch (err) {
		return failed(m.REVIEW_SAMPLING_FAILED, err);
	}
}

export const POST = withResolvedParams(withRouteAccess("cases.configure", POSTHandler, { requireDbConfig: true }));
