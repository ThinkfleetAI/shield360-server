import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runLearningForAll } from "@/lib/security/rasp/learning-store";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/learning/cron — SHIELD: RASP learning mode,
// the scheduled run over every project environment. Cron-only. Safe to run
// twice: suggestions are keyed by what they suggest, so a second run
// refreshes the same rows; nothing is applied.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runLearningForAll());
}
