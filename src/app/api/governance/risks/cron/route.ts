import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runRiskScan } from "@/lib/platform/governance/risk/scan";

export const dynamic = "force-dynamic";

// POST /api/governance/risks/cron — the scheduled risk scan. Cron-only.
// Safe to run twice: risks are keyed by what they are about, a lapsed
// acceptance is reopened by exactly one run, and each threshold crossing is
// raised once.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const { scanned, created, reopened, alerts, failed } = await runRiskScan();
	return Response.json({ scanned, created, reopened, alerts, failed });
}
