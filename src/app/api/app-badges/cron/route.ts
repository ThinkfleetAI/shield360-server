import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runBadgeEvaluation } from "@/lib/security/badges/evaluate";

export const dynamic = "force-dynamic";

// SHIELD: "Secured by Shield360" badge — POST /api/app-badges/cron: evaluate
// every enabled badge (every 15 minutes, lib/security/badges/cron.ts), revoke
// those that stopped passing and alert their organisations. Cron-only; once
// across the fleet, under a lease.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runBadgeEvaluation());
}
