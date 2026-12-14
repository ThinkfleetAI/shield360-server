import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runScheduledInspection } from "@/lib/platform/connectors/inspection/scheduled";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/inspection/cron/scan — the scheduled job: run the built-in
// sensitive-data detector over the last few minutes of every project database.
// Cron-only; safe to run twice (see lib/platform/connectors/inspection/scheduled.ts).

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runScheduledInspection());
}
