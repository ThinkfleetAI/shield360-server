import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runLogMetrics } from "@/lib/platform/logs/metrics/run";
import { liveLogMetricDeps } from "@/lib/platform/logs/metrics/live";

export const dynamic = "force-dynamic";

// POST /api/log-metrics/cron — SHIELD: log-based metrics, the scheduled run
// (lib/platform/logs/metrics/run.ts). Cron-only. Safe to run twice: each
// metric is claimed, points are replaced by key, and a second run in the same
// process returns at once.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runLogMetrics(liveLogMetricDeps));
}
