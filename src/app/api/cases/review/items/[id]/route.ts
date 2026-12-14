import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseReviewDecision } from "@/lib/platform/cases/input";
import { decideItem, getItem } from "@/lib/platform/cases/review";
import { auditCase, caseFlags, failed } from "@/lib/platform/cases/routes";
import { isRecordId } from "@/lib/platform/cases/types";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one review item.
//
// GET   /api/cases/review/items/<id> — the item: what was sampled, when, its
//   metadata and whether its content can be opened (…/content).
// PATCH /api/cases/review/items/<id> — { outcome: compliant | violation |
//   false_positive, note?, openCase? } records the review; a violation may
//   open a case with the item as its evidence. An item is reviewed once.

type Context = { params?: { id?: string } };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const item = await getItem(session.databaseConfigId, id);
		if (!item) return Response.json({ err: m.REVIEW_ITEM_NOT_FOUND }, { status: 404 });
		return Response.json({ data: { item, ...(await caseFlags(request)) } });
	} catch (err) {
		return failed(m.CASES_LOAD_FAILED, err);
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRecordId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, decision] = parseReviewDecision(parsed.data);
	if (parseErr || !decision) return Response.json({ err: parseErr }, { status: 400 });
	// Opening a case from a review needs the permission to open cases.
	if (decision.openCase && !(await caseFlags(request)).canManage) return Response.json({ err: m.REVIEW_CASE_NOT_ALLOWED }, { status: 403 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refusal, result] = await decideItem(session.databaseConfigId, id, decision, session.userId);
		if (refusal || !result) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		await auditCase("cases.review", "review_item", id, {
			tenantId: session.databaseConfigId,
			outcome: decision.outcome,
			source: result.item.source,
			policyId: result.item.policyId ?? "",
			caseId: result.caseId ?? "",
		});
		if (result.caseId) await auditCase("cases.create", "security_case", result.caseId, { tenantId: session.databaseConfigId, source: "review", reviewItem: id });
		return Response.json({ data: result });
	} catch (err) {
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const GET = withResolvedParams(withRouteAccess("cases.review", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("cases.review", PATCHHandler, { requireDbConfig: true }));
