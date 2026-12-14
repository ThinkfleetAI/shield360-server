import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runFairUseMeter } from "@/lib/base316/fair-use-meter";

export const dynamic = "force-dynamic";

// SHIELD: hosted fair use.
// POST /api/billing/fair-use/run — the hourly fair-use job (hosted SaaS):
// count each organisation's telemetry spans this month on Shield360's
// ClickHouse, and alert at 90%, 100% and the hard ceiling of its allowance.
// Cron-only; a no-op outside the hosted SaaS.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runFairUseMeter());
}
