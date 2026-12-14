import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runUsageMetering } from "@/lib/usage/job";

export const dynamic = "force-dynamic";

// SHIELD: usage metering — POST /api/usage/cron, the daily job: recount every
// organisation's monitored people and production AI applications for the
// month (and finalise the month before), then raise the usage threshold
// alerts it newly crosses. Cron-only. Safe to run twice. The request body is
// not read.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const summary = await runUsageMetering();
	// SHIELD: usage reporting — the hosted edition meters each paying
	// organisation's month in Base316 after the count. Never fails the job.
	const { usesBase316 } = await import("@/lib/base316/config");
	if (!usesBase316()) return Response.json(summary);
	const { reportMonthlyUsageToBase316, reportPillarUsageToBase316 } = await import("@/lib/billing/usage-recorder");
	const base316 = await reportMonthlyUsageToBase316().catch(() => null);
	// SHIELD: four-pillar billing — the previous UTC day's metered usage (idempotent per organization, day and meter).
	const pillars = await reportPillarUsageToBase316().catch(() => null);
	return Response.json({ ...summary, base316, pillars });
}
