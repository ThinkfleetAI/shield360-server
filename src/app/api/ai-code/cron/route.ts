import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { walkDueRepositories } from "@/lib/platform/ai-code/run";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// POST /api/ai-code/cron — the scheduled job: walks every connected
// repository whose last walk is old enough. Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await walkDueRepositories());
}
