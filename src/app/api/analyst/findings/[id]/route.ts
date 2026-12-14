import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { changeFinding, getFindingRow, parseFindingChange, toFindingViewFor } from "@/lib/platform/analyst/findings";
import { AnalystError, withAnalystScope } from "@/lib/platform/analyst/scope";
import { isAnalystId } from "@/lib/platform/analyst/types";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET   /api/analyst/findings/<id> — one finding.
// PATCH /api/analyst/findings/<id> — { status?, feedback?, feedbackNote? }:
//   mark it useful or noise (anyone who may read findings), and acknowledge,
//   dismiss or resolve it (analyst.manage, checked here per field).
//
// Both act on the caller's current environment: a finding in another one is
// not found.

type Context = { params?: { id?: string } | Promise<{ id?: string }> };

async function idOf(context: Context) {
	const params = await context?.params;
	return params?.id;
}

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await idOf(context);
	if (!isAnalystId(id)) return Response.json({ err: m.ANALYST_INVALID_ID }, { status: 400 });
	return withAnalystScope(request, async (scope) => {
		const row = await getFindingRow(scope.databaseConfigId, id);
		if (!row) throw new AnalystError(m.ANALYST_FINDING_NOT_FOUND, 404);
		return { finding: toFindingViewFor(row, scope.canSeePeople), canManage: scope.canManage };
	});
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await idOf(context);
	if (!isAnalystId(id)) return Response.json({ err: m.ANALYST_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseFindingChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });
	return withAnalystScope(request, async (scope) => {
		// Feedback is open to every reader; triage is not.
		if (change.status && !scope.canManage) throw new AnalystError(m.ANALYST_TRIAGE_FORBIDDEN, 403);
		const saved = await changeFinding(scope.databaseConfigId, id, change, { userId: scope.userId, email: scope.email });
		if (!saved) throw new AnalystError(m.ANALYST_FINDING_NOT_FOUND, 404);
		// The status and the feedback; not the note, which is free text.
		await recordAuditEvent({
			action: "analyst.finding.update",
			category: "change",
			targetType: "analyst_finding",
			targetId: id,
			metadata: {
				tenantId: scope.databaseConfigId,
				kind: saved.after.kind,
				status: saved.after.status,
				previousStatus: saved.before.status,
				feedback: saved.after.feedback,
				noteChanged: saved.after.feedbackNote !== saved.before.feedbackNote,
			},
		});
		return { finding: toFindingViewFor(saved.after, scope.canSeePeople) };
	});
}

export const GET = withResolvedParams(withRouteAccess("analyst.read", GETHandler, { requireDbConfig: true }));
// A change, so refused by a read-only licence even though reading findings is enough for feedback.
export const PATCH = withResolvedParams(withLicensedChange(withRouteAccess("analyst.read", PATCHHandler, { requireDbConfig: true })));
