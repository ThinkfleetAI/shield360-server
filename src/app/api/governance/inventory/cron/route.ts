import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runInventoryScan } from "@/lib/platform/governance/inventory/scan";

export const dynamic = "force-dynamic";

// POST /api/governance/inventory/cron — the scheduled new-asset scan. Cron-only.
// Safe to run twice: an asset is registered by exactly one run, and only that
// run raises its alert.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const { scanned, newAssets, alerts, failed } = await runInventoryScan();
	return Response.json({ scanned, newAssets, alerts, failed });
}
