import getMessage from "@/constants/messages";
import { isAnswerReportReason, recordAnswerReport } from "@/lib/platform/copilot/answer-report";
import { copilotRoute, jsonObject } from "@/lib/platform/copilot/route";

export const dynamic = "force-dynamic";

// POST /api/copilot/v1/answer-reports — SHIELD: "Report a wrong answer".
// { reason: wrong | unsupported | outdated | harmful | other, verdict? }.
// Codes only: the answer itself is never sent or kept.

const VERDICT = /^[a-z_]{1,40}$/;

export const POST = copilotRoute("copilot.answer_report.create", "change", async ({ caller, request }) => {
	const m = getMessage();
	const body = await jsonObject(request, 4 * 1024);
	if (!body) return { status: 400, body: { err: m.MALFORMED_INPUTS } };
	if (!isAnswerReportReason(body.reason)) return { status: 400, body: { err: m.COPILOT_INVALID_FIELD("reason") } };
	if (body.verdict !== undefined && (typeof body.verdict !== "string" || !VERDICT.test(body.verdict))) {
		return { status: 400, body: { err: m.COPILOT_INVALID_FIELD("verdict") } };
	}
	const record = await recordAnswerReport({
		tenantId: caller.tenantId,
		reporterUserId: caller.userId,
		agentId: caller.id,
		surface: "copilot",
		reason: body.reason,
		verdict: typeof body.verdict === "string" ? body.verdict : null,
	});
	return { status: 201, body: { ...record, summary: m.COPILOT_ANSWER_REPORTED }, targetId: record.id, audit: { reason: record.reason } };
});
