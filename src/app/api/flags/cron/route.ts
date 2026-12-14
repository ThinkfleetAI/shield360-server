import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runDueSchedules } from "@/lib/platform/flags/schedules";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — POST /api/flags/cron, the scheduled job: applies the
// scheduled rollout steps that are due, each through change control as the
// schedule's author. Cron-only. Safe to run twice: each schedule is claimed
// before it runs.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const result = await runDueSchedules();
	return Response.json(result);
}
