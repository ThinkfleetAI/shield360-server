import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runPlansMaintenance } from "@/lib/base316/plans-maintenance";

export const dynamic = "force-dynamic";

// POST /api/billing/plans/run — the daily plans job (hosted SaaS): idle free
// organisations are warned, then closed; old webhook receipts are pruned.
// Cron-only; a no-op outside the hosted SaaS.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runPlansMaintenance());
}
