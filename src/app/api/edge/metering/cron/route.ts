import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { reportEdgeMarketplaceUsage } from "@/lib/platform/edge/marketplace-metering";

export const dynamic = "force-dynamic";

// SHIELD: marketplace metering — POST /api/edge/metering/cron, hourly: the
// closed hours of Edge instances launched from a cloud marketplace image go
// to Base316 (instance-hours and GB proxied), which reports them to the
// cloud. Cron-only. Safe to run twice. The request body is not read.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await reportEdgeMarketplaceUsage());
}
