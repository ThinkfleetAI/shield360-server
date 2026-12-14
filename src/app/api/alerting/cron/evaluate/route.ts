import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { processDeliveries } from "@/lib/alerts/delivery";
import { liveMetricSources } from "@/lib/alerts/rules/metrics";
import { runRuleEvaluation } from "@/lib/alerts/rules/evaluate";
// SHIELD: escalation steps and lapsing acknowledgements run with the rules.
import { expireAcknowledgements, runEscalations } from "@/lib/alerts/escalation";
// SHIELD: enforcement coverage — devices that stopped calling in.
import { runSilentDeviceAlerts } from "@/lib/platform/collector/coverage-store";
// SHIELD: problems — signals grouped over the service map, after delivery.
import { runProblemGrouping } from "@/lib/problems/run";
import { liveProblemDeps } from "@/lib/problems/live";

export const dynamic = "force-dynamic";

// POST /api/alerting/cron/evaluate — the scheduled job: read the alert rules
// that are due, raise and resolve alerts, then send what that queued.
// Cron-only. Safe to run twice: each rule is claimed before it is read.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const evaluation = await runRuleEvaluation(liveMetricSources);
	// Neither may stop the queued notifications going out.
	const acknowledgementsExpired = await expireAcknowledgements().catch(() => null);
	const escalation = await runEscalations().catch(() => null);
	// SHIELD: before delivery, so a silent device's alert goes out this tick.
	const coverage = await runSilentDeviceAlerts().catch(() => null);
	const delivery = await processDeliveries();
	const problems = await runProblemGrouping(liveProblemDeps).catch(() => null);
	return Response.json({ evaluation, acknowledgementsExpired, escalation, coverage, delivery, problems });
}
