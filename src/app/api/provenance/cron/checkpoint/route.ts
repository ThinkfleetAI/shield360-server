import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { pruneRecordClaims, runProvenanceCheckpoints } from "@/lib/platform/provenance/ledger";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/provenance/cron/checkpoint — the scheduled job: sign a
// checkpoint over every tenant's provenance records appended since its last
// one. Cron-only; safe to run twice (a checkpoint is signed under the chain
// head's lock, and one with nothing new is not made). It also prunes record
// claims older than the dedupe window (ledger.ts).

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const checkpoints = await runProvenanceCheckpoints();
	let claimsPruned = 0;
	try {
		claimsPruned = await pruneRecordClaims();
	} catch (err) {
		consoleLog(`provenance claim pruning failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
	}
	return Response.json({ ...checkpoints, claimsPruned });
}
