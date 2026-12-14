import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { processQueryJobQueue } from "@/lib/platform/telemetry/query-jobs/run";

export const dynamic = "force-dynamic";

// POST /api/telemetry-query-jobs/process — the scheduled job: runs queued
// background telemetry queries and removes expired results. Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await processQueryJobQueue());
}
