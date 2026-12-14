import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runBudgetEvaluation } from "@/lib/budgets/evaluate";
import { liveSpendSources } from "@/lib/budgets/measure";

export const dynamic = "force-dynamic";

// POST /api/budgets/cron — the scheduled job: measure every enabled budget,
// forecast its period end, and raise the alerts it crosses. Cron-only. Safe
// to run twice: each budget is claimed before it is read.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const result = await runBudgetEvaluation({ sources: liveSpendSources });
	return Response.json(result);
}
