import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runTraceRollupBackfill } from "@/lib/platform/telemetry/trace-rollups/backfill";

export const dynamic = "force-dynamic";

// POST /api/telemetry-rollups/backfill — the scheduled job: rebuilds a few past
// days of every database's span rollups and trace index. Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runTraceRollupBackfill());
}
