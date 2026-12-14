import prisma from "@/lib/prisma";
import { AGENT_TEST_TRANSCRIPT_RETENTION_DAYS } from "@/lib/platform/retention/periods";

// How long agent test transcripts are kept.
//
// A transcript holds what the agent under test was asked and what it said,
// which can include a customer's data. It is emptied once the result is
// AGENT_TEST_TRANSCRIPT_RETENTION_DAYS old. The result itself (outcome, score,
// assertions, latency, tokens) is kept, so regression comparison across runs
// still works. Pruning runs from the agent-tests cron, at most once an hour
// per process.

const DAY_MS = 86_400_000;
const PRUNE_EVERY_MS = 3_600_000;

let lastPrunedAt = 0;

export async function pruneAgentTestTranscripts({
	now = new Date(),
	days = AGENT_TEST_TRANSCRIPT_RETENTION_DAYS,
}: { now?: Date; days?: number } = {}): Promise<{ cleared: number; cutoff: string }> {
	const cutoff = new Date(now.getTime() - days * DAY_MS);
	const { count } = await prisma.agentTestResult.updateMany({
		where: { createdAt: { lt: cutoff }, NOT: { transcript: { equals: {} } } },
		data: { transcript: {} },
	});
	return { cleared: count, cutoff: cutoff.toISOString() };
}

/** pruneAgentTestTranscripts, unless this process ran it within the hour. */
export async function maybePruneAgentTestTranscripts(now = new Date()): Promise<number | null> {
	if (now.getTime() - lastPrunedAt < PRUNE_EVERY_MS) return null;
	lastPrunedAt = now.getTime();
	const { cleared } = await pruneAgentTestTranscripts({ now });
	return cleared;
}

/** For tests. */
export function resetTranscriptPruneClock() {
	lastPrunedAt = 0;
}
