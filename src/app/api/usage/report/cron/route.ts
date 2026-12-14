import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runUsageReporting } from "@/lib/usage/reporting";

export const dynamic = "force-dynamic";

// SHIELD: usage reporting — POST /api/usage/report/cron, hourly: sends this
// self-hosted install's usage report when one is due (about once a day, with
// backoff after failures). Does nothing unless the install is licensed and
// SHIELD360_USAGE_REPORTING is not off. Cron-only. The request body is not
// read. Never fails the scheduler: the outcome is a summary.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runUsageReporting());
}
