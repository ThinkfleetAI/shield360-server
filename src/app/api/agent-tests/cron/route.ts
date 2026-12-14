import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { enqueueDueSchedules, processQueue } from "@/lib/agent-tests/runs";
import { maybePruneAgentTestTranscripts } from "@/lib/agent-tests/transcript-retention";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// POST /api/agent-tests/cron — the scheduled tick: queues suites whose
// schedule is due, marks runs whose worker died as timed out, and starts
// queued runs while there is room. Runs continue in the background. Hourly,
// it also empties transcripts past their retention. Cron-only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const queued = await enqueueDueSchedules();
	const { started } = await processQueue();
	// Retention never holds up the queue.
	const transcriptsCleared = await maybePruneAgentTestTranscripts().catch((err) => {
		consoleLog(`Agent test transcript pruning failed: ${err instanceof Error ? err.message : String(err)}`);
		return null;
	});
	return Response.json({ data: { queued: queued.length, started: started.length, transcriptsCleared } });
}
