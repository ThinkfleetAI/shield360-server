import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runDueDeletions } from "@/lib/offboarding/deletion";

export const dynamic = "force-dynamic";

// POST /api/organisation/closure/run — the daily job: deletes organisations
// whose deletion date has passed, unless a legal hold is active. Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runDueDeletions());
}
