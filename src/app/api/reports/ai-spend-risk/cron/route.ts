import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runDueReports } from "@/lib/reports/ai-spend-risk/schedule";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/reports/ai-spend-risk/cron — the monthly email of the AI
// spend & risk report. Cron-only. Safe to run twice: each schedule is claimed
// before it is built and its month recorded once sent.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runDueReports());
}
