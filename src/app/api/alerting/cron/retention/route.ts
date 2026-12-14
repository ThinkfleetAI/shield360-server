import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runAlertRetention } from "@/lib/alerts/retention";
// SHIELD: Copilot integration — approval summaries and OAuth tokens age out with the same daily job.
import { runAgentGatewayRetention } from "@/lib/platform/agent-gateway/retention";
// SHIELD: agent data gateway — access records age out with the same daily job.
import { purgeDataAccessRecords } from "@/lib/platform/data-gateway/retention";
// SHIELD: assessment leads — retake reminders and the two-year purge.
import { runAssessmentLeadRetention } from "@/lib/platform/assessment/leads";
// SHIELD: automation workflows — finished runs older than 90 days go with the same daily job.
import { purgeAutomationRuns } from "@/lib/automation/runner";

export const dynamic = "force-dynamic";

// POST /api/alerting/cron/retention — the daily job: delete closed alerts
// older than ALERTS_RETENTION_DAYS, and old delivery records; blank old
// gateway approval summaries and delete expired or revoked agent OAuth
// tokens; delete data gateway access records past their horizon, except
// those a legal hold covers; send due assessment retake reminders and delete
// old assessment leads. Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const alerts = await runAlertRetention();
	const gateway = await runAgentGatewayRetention();
	const dataAccess = await purgeDataAccessRecords();
	const assessment = await runAssessmentLeadRetention();
	const automationRuns = await purgeAutomationRuns().catch(() => null);
	return Response.json({ ...alerts, ...gateway, ...dataAccess, ...assessment, automationRuns });
}
