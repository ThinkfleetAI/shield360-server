import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runBehaviorLearningForAll } from "@/lib/security/rasp/behavior-store";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/behavior-profile/cron — SHIELD: behavior
// profiles, the scheduled learning run: apps whose learning window or new
// version relearn has ended get their profile. Cron-only, under a lease (one
// worker at a time). Safe to run twice: an app is learned once per window.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runBehaviorLearningForAll());
}
