import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runBehaviorForAll } from "@/lib/behavior/run";
import { liveBehaviorDeps } from "@/lib/behavior/live";

export const dynamic = "force-dynamic";

// POST /api/behavior/cron — SHIELD: behavior engine, the scheduled
// run (lib/behavior/run.ts). Cron-only. Safe to run twice: series rows and
// findings are keyed, and a second run in the same process returns at once.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const result = await runBehaviorForAll(liveBehaviorDeps);
	// SHIELD: behavior learning — the traffic learner runs on the same tick, after the engine (lib/behavior/traffic/live.ts).
	const { runTrafficLearning } = await import("@/lib/behavior/traffic/live");
	const learning = await runTrafficLearning().catch(() => null);
	return Response.json({ ...result, learning });
}
