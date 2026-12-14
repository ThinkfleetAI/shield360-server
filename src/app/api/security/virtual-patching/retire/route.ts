import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { retireForAll } from "@/lib/security/patch-feed/retire-run";
import { autoProtectForAll } from "@/lib/security/patch-feed/auto-protect-run";
// SHIELD: virtual patching — effectiveness counts, after the protections settled.
import { recordStatsForAll } from "@/lib/security/patch-feed/effectiveness-run";
// SHIELD: virtual patching — automatic promotion and step back, after the counts.
import { promoteForAll } from "@/lib/security/patch-feed/promote-run";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// SHIELD: POST /api/security/virtual-patching/retire — the scheduled
// auto-retire of protections the Known CVEs screen switched on, once their
// exposure is resolved (lib/security/patch-feed/retire-run.ts). Cron-only: the
// middleware checks the header against CRON_JOB_ROUTES too, and this repeats
// it so the route is safe on its own. Answers counts only.
//
// SHIELD: virtual patching — automatic protection runs right after, in the
// same job (lib/security/patch-feed/auto-protect-run.ts): exposed CVEs on apps
// that run Edge and the SDK are protected in monitor.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const retired = await retireForAll();
	const autoProtected = await autoProtectForAll();
	// SHIELD: virtual patching — then yesterday's and today's attempts per protection in force (effectiveness-run.ts).
	const effectiveness = await recordStatsForAll().catch(() => ({ environments: 0, written: 0, failed: 1 }));
	// SHIELD: virtual patching — then the step back and the opt-in promotion to block, on those fresh counts (promote-run.ts).
	const promotion = await promoteForAll().catch(() => ({ environments: 0, promoted: 0, demoted: 0, deferred: 0, failed: 1 }));
	return Response.json({ ...retired, autoProtected, effectiveness, promotion });
}
