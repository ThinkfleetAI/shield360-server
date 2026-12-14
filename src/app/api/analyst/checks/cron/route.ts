import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runDueCheckScans } from "@/lib/platform/analyst/checks/schedule";

export const dynamic = "force-dynamic";

// POST /api/analyst/checks/cron — the analyst's own checks, on schedule.
// Cron-only. Scans the environments due their daily scan, a few per tick.
// Safe to run twice: each environment's scan holds a lease.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runDueCheckScans());
}
