import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runDueMissedThreatScans } from "@/lib/security/missed-threats/scan";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — POST /api/analyst/missed-threats/cron: the missed-threat
// detectors, on schedule. Cron-only. A few due environments per tick, one
// bounded query per detector. Safe to run twice: each environment holds a lease.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runDueMissedThreatScans());
}
