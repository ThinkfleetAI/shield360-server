import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { processExportQueue } from "@/lib/offboarding/export";

export const dynamic = "force-dynamic";

// POST /api/organisation/export/process — the scheduled job: builds queued
// exports and removes expired archives. Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await processExportQueue());
}
