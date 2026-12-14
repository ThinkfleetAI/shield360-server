import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { processCaseInvestigations } from "@/lib/platform/analyst/case-investigation/worker";
// SHIELD: AI attack story — queued stories run beside the investigations.
import { processAttackStories } from "@/lib/platform/analyst/case-investigation/attack-story/worker";
import { processInvestigations } from "@/lib/platform/analyst/investigation/worker";

export const dynamic = "force-dynamic";

// POST /api/analyst/cron — the AI analyst's scheduled job. Cron-only. Runs a
// few queued alert and case investigations. Safe to run twice: each is claimed with a
// lease, and its finding is keyed by the alert.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	// SHIELD: AI investigator — security cases run beside alerts, so neither holds the other up.
	// SHIELD: Investigate an issue — questions whose run died, or never started, are picked up here.
	const issueTurns = async () => (await import("@/lib/platform/analyst/issue/runner")).processIssueTurns();
	const [summary, cases, stories, issues] = await Promise.all([processInvestigations(), processCaseInvestigations(), processAttackStories(), issueTurns()]);
	return Response.json({ ...summary, cases, stories, issues });
}
