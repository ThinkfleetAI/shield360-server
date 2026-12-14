import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runDetectionScan } from "@/lib/platform/detections/run";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/rule-engine/detections/cron — the scheduled detection scan.
// Cron-only. Safe to run twice at once: each due rule is claimed by exactly one
// run, and alerts are deduplicated by rule, group and window.
//
// SHIELD: security cases — the same five-minute run raises SLA breach alerts
// for open cases and samples the review policies that are due (once a day
// each). Either failing never fails the scan.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const { due, evaluated, matched, alerts, suppressed, failed, skipped } = await runDetectionScan();
	const cases = await runCaseJobs();
	return Response.json({ due, evaluated, matched, alerts, suppressed, failed, skipped, cases });
}

async function runCaseJobs() {
	try {
		const [{ runCaseSlaAlerts }, { runDueSampling }] = await Promise.all([import("@/lib/platform/cases/sla"), import("@/lib/platform/cases/review")]);
		const sla = await runCaseSlaAlerts();
		const sampling = await runDueSampling();
		return { slaAlerts: sla.alerts, sampled: sampling.sampled };
	} catch (err) {
		consoleLog(`Case jobs failed: ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
}
