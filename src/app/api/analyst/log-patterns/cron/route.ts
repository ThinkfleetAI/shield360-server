import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runDuePatternScans } from "@/lib/platform/analyst/log-patterns/scan";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — POST /api/analyst/log-patterns/cron: the log pattern
// miner, on schedule. Cron-only. Reads a few due environments' latest logs
// (one bounded query each). Safe to run twice: each environment holds a lease.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runDuePatternScans());
}
