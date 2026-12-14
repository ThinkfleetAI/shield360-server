import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runSequenceScan } from "@/lib/platform/sequence-policies/scanner";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/sequence-policies/cron/scan — the scheduled job: evaluate
// every enabled sequence policy over recent coding-agent traces and gateway
// calls, recording what live enforcement could not see. Cron-only; safe to run
// twice (see lib/platform/sequence-policies/scanner.ts).

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runSequenceScan());
}
