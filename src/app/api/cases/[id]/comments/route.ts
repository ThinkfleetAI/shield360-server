import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isCaseId, parseComment } from "@/lib/platform/cases/input";
import { addComment } from "@/lib/platform/cases/records";
import { auditCase, failed } from "@/lib/platform/cases/routes";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/cases/<id>/comments { body } — a comment on a case's
// timeline. The audit log records that a comment was made, never its text.

type Context = { params?: { id?: string } };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, body] = parseComment(parsed.data);
	if (parseErr || body === null) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refusal, event] = await addComment(session.databaseConfigId, id, body, session.userId);
		if (refusal || !event) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		await auditCase("cases.comment", "security_case", id, { tenantId: session.databaseConfigId, length: body.length });
		return Response.json({ data: { event } }, { status: 201 });
	} catch (err) {
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const POST = withResolvedParams(withRouteAccess("cases.manage", POSTHandler, { requireDbConfig: true }));
