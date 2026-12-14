import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import "@/lib/platform/connectors/pull/families";
import { runDueSyncs } from "@/lib/platform/connectors/pull/schedule";

export const dynamic = "force-dynamic";

// POST /api/connector-sync — the scheduled job: syncs every scheduled
// connector (identity & security, AI spend, network, exports) whose interval
// has passed. Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runDueSyncs());
}
