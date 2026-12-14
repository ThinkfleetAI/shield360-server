import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { parseAnswerReport, reportAnswer } from "@/lib/platform/office-addin/reports";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — "Report a wrong answer".
//
// POST /api/office-addin/reports
//   { host, basis, verdict, expectedVerdict, reasonCode, sourceIds, provider, model }
//   Records the report through reportAnswer() (source type "answer_report")
//   and answers with its id, so the add-in can confirm it was recorded. Codes
//   and ids only; any other field (a claim's text, a note) is ignored and
//   never stored. Reviewing reports belongs to the reviewer case queue.

async function POSTHandler(request: Request, caller: AddinCaller) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, report] = parseAnswerReport(parsed.data);
	if (err || !report) return Response.json({ err }, { status: 400 });
	try {
		const created = await reportAnswer({ tenantId: caller.databaseConfigId, reporterUserId: caller.userId, report });
		await recordAuditEvent({
			action: "office_addin.report",
			category: "change",
			targetType: "content_check_report",
			targetId: created.id,
			metadata: {
				tenantId: caller.databaseConfigId,
				userId: caller.userId,
				via: caller.via,
				sourceType: created.sourceType,
				host: report.host,
				verdict: report.verdict,
				expectedVerdict: report.expectedVerdict,
				reasonCode: report.reasonCode,
			},
		}).catch(() => undefined);
		return Response.json({ data: { report: created } }, { status: 201 });
	} catch (error) {
		consoleLog(`Answer report could not be saved: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const POST = withAddinAccess("evaluation.run", POSTHandler);
