import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requestCaseInvestigation } from "@/lib/platform/analyst/case-investigation/queue";
import { CASE_QUESTION_MAX } from "@/lib/platform/analyst/case-investigation/types";
import { caseInvestigationView } from "@/lib/platform/analyst/case-investigation/view";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isCaseId } from "@/lib/platform/cases/input";
import { auditCase, failed } from "@/lib/platform/cases/routes";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: the AI investigator on one security case.
//
// GET  /api/cases/<id>/investigation — where it has got to, what it found, and
//   the evidence it proposes linking.
// POST /api/cases/<id>/investigation { question? } — run it, or run it again.
//   Subject to the analyst being on, a model being configured, and the
//   allowance. Its text goes to the same readers as the case, so nothing a
//   person asks is written to the audit log.
//
// Both act on the caller's own database config: a case in another one is not
// found.

type Context = { params?: { id?: string } };

async function GETHandler(_request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const view = await caseInvestigationView(session.databaseConfigId, id);
		if (!view) return Response.json({ err: m.CASE_NOT_FOUND }, { status: 404 });
		return Response.json({ data: view });
	} catch (err) {
		return failed(m.CASES_LOAD_FAILED, err);
	}
}

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody<{ question?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const raw = parsed.data?.question ?? "";
	if (typeof raw !== "string" || raw.length > CASE_QUESTION_MAX) return Response.json({ err: m.CASE_AI_QUESTION_INVALID(CASE_QUESTION_MAX) }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const refusal = await requestCaseInvestigation(session.databaseConfigId, id, session.userId, raw.trim());
		if (refusal) return Response.json({ err: refusal.err }, { status: refusal.status });
		await auditCase("cases.ai_investigation", "security_case", id, { tenantId: session.databaseConfigId, asked: !!raw.trim() });
		return Response.json({ data: await caseInvestigationView(session.databaseConfigId, id) }, { status: 202 });
	} catch (err) {
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const GET = withResolvedParams(withRouteAccess("cases.read", GETHandler, { requireDbConfig: true }));
export const POST = withResolvedParams(withRouteAccess("cases.manage", POSTHandler, { requireDbConfig: true }));
