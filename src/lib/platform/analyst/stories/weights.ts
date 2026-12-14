import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { parseStory, type FindingRow } from "../findings";
import { isFindingFeedback, type FindingFeedback } from "../types";

// What readers' feedback teaches the story pass, per environment and pattern.
//
// Each story is filed under one pattern: the named risky combination with the
// largest bonus that it completes, or "multi_signal". Marking a story useful
// or noise adds a vote to that pattern in that environment, and the pattern's
// weight — a multiplier on its stories' scores — is worked out from the votes:
//
//   weight = clamp(UP ^ useful × DOWN ^ noise, MIN, MAX)
//
// so three noise votes take a pattern from 1 to about a third, and it never
// falls below a quarter or rises above double: feedback can quieten a
// pattern, not silence it, and cannot make one shout. The weight is a pure
// function of the tally, so changing or withdrawing a vote undoes exactly
// what it did. Weights are per environment: one team's noise is not
// another's.

export const PATTERN_WEIGHT = { up: 1.2, down: 0.7, min: 0.25, max: 2 } as const;

export function weightFor(useful: number, noise: number): number {
	const raw = Math.pow(PATTERN_WEIGHT.up, Math.max(0, useful)) * Math.pow(PATTERN_WEIGHT.down, Math.max(0, noise));
	return Math.round(Math.min(PATTERN_WEIGHT.max, Math.max(PATTERN_WEIGHT.min, raw)) * 1000) / 1000;
}

/** The environment's pattern weights; a pattern without votes is absent, and weighs 1. */
export async function loadPatternWeights(databaseConfigId: string): Promise<Map<string, number>> {
	const rows = await prisma.analystPatternWeight.findMany({ where: { databaseConfigId }, select: { pattern: true, weight: true }, take: 100 });
	return new Map(rows.map((r) => [r.pattern, Number.isFinite(r.weight) ? r.weight : 1]));
}

const vote = (feedback: unknown): FindingFeedback | null => (isFindingFeedback(feedback) ? feedback : null);

/** How a feedback change moves the tally: the old vote taken back, the new one added. */
export function voteDelta(before: unknown, after: unknown): { useful: number; noise: number } {
	const was = vote(before);
	const is = vote(after);
	const delta = { useful: 0, noise: 0 };
	if (was === is) return delta;
	if (was) delta[was] -= 1;
	if (is) delta[is] += 1;
	return delta;
}

/** Applies a story's feedback change to its pattern's weight. Never throws: feedback is saved whatever happens here. */
export async function recordStoryFeedback(before: Pick<FindingRow, "feedback">, after: Pick<FindingRow, "kind" | "feedback" | "evidence" | "organisationId" | "databaseConfigId">): Promise<void> {
	try {
		if (after.kind !== "story") return;
		const story = parseStory((after.evidence as Record<string, unknown> | null)?.story);
		if (!story) return;
		const delta = voteDelta(before.feedback, after.feedback);
		if (!delta.useful && !delta.noise) return;
		const where = { databaseConfigId_pattern: { databaseConfigId: after.databaseConfigId, pattern: story.pattern } };
		const row = await prisma.analystPatternWeight.upsert({
			where,
			create: {
				organisationId: after.organisationId,
				databaseConfigId: after.databaseConfigId,
				pattern: story.pattern,
				useful: Math.max(0, delta.useful),
				noise: Math.max(0, delta.noise),
				weight: weightFor(Math.max(0, delta.useful), Math.max(0, delta.noise)),
			},
			update: { useful: { increment: delta.useful }, noise: { increment: delta.noise } },
		});
		const useful = Math.max(0, row.useful);
		const noise = Math.max(0, row.noise);
		await prisma.analystPatternWeight.update({ where, data: { useful, noise, weight: weightFor(useful, noise) } });
	} catch (err) {
		consoleLog(`AI analyst story feedback not applied: ${err instanceof Error ? err.name : "error"}`);
	}
}
