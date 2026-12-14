import getMessage from "@/constants/messages";
import { appBaseUrl } from "@/lib/alerts/channels/format";
import { findProcedures } from "@/lib/platform/copilot/procedures";
import { copilotRoute } from "@/lib/platform/copilot/route";

export const dynamic = "force-dynamic";

// GET /api/copilot/v1/procedures?task=<what you are doing> — SHIELD: "Which
// procedure applies to <task>?". The best-matching contexts the calling
// agent has been granted, the first with an excerpt.

// eslint-disable-next-line no-control-regex
const TASK = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]{2,500}$/;

export const GET = copilotRoute("copilot.procedures.read", "access", async ({ caller, request }) => {
	const m = getMessage();
	const task = (new URL(request.url).searchParams.get("task") || "").trim();
	if (!TASK.test(task)) return { status: 400, body: { err: m.COPILOT_TASK_REQUIRED } };
	const procedures = await findProcedures(caller.tenantId, caller.id, task, appBaseUrl());
	return {
		status: 200,
		body: { task, procedures, summary: procedures.length ? m.COPILOT_PROCEDURE_FOUND(procedures[0].name) : m.COPILOT_PROCEDURE_NONE },
		audit: { matches: procedures.length },
	};
});
