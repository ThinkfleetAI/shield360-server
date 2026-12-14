import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runDueExports } from "@/lib/platform/siem/exporter";

export const dynamic = "force-dynamic";

// POST /api/integrations/siem/run — the every-minute job: each due
// destination sends what arrived since its cursor. Cron-only; middleware
// checks the cron secret too, and this repeats it.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runDueExports());
}
