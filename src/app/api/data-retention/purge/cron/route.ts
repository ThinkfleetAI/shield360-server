import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runAiSecurityPurges } from "@/lib/platform/retention/ai-security-retention-store";
// SHIELD: content capture — captured contents of environments that stopped capturing, and the credential store's period.
import { runCapturePurges } from "@/lib/platform/capture/purge";

export const dynamic = "force-dynamic";

// SHIELD: data retention — POST /api/data-retention/purge/cron: runs the
// purges a shortened retention period queued (AI security findings, captured
// contents) and the credential store's retention. Cron only. Safe to run
// twice: each job is claimed before it runs.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const ai = await runAiSecurityPurges();
	const capture = await runCapturePurges();
	return Response.json({ ...ai, capture });
}
