// SHIELD: findings — was the corrective action effective? Pure.
//
// When the action is marked done the review is scheduled (workflow.ts). The
// period judged runs from the UTC day after the action was done to the last
// day before the review date. The control history settles it only when the
// review date has passed and every linked control was met on every day of the
// period. A day without a snapshot is not recorded and never counts as met,
// as everywhere else the history is read. When the history cannot settle it
// (no linked controls, a day not met or not recorded), a reviewer records a
// judgement with a reason instead.

import { addDays, dayKey, dayRange, previousUtcDay, startOfUtcDay, type ControlHistory } from "@/lib/platform/governance/controls/history-model";
import type { ControlEffectiveness, EffectivenessCheck, FindingStatus } from "./types";

export type EffectivenessInput = {
	status: FindingStatus;
	controlIds: string[];
	actionDoneAt: Date | null;
	effectivenessReviewAt: Date | null;
};

/** The days the review judges, as yyyy-mm-dd: from the day after the action was done to the day before the review date. */
export function reviewPeriod(actionDoneAt: Date, reviewAt: Date): { from: string; to: string } {
	return { from: dayKey(addDays(startOfUtcDay(actionDoneAt), 1)), to: dayKey(addDays(startOfUtcDay(reviewAt), -1)) };
}

/**
 * The range of history to read for a finding awaiting its review: the review
 * period, cut at the last full UTC day while it is still running. Null when
 * there is nothing to read yet.
 */
export function historyRangeToRead(input: EffectivenessInput, now: Date): { from: string; to: string } | null {
	if (input.status !== "action_done" || !input.actionDoneAt || !input.effectivenessReviewAt || !input.controlIds.length) return null;
	const period = reviewPeriod(input.actionDoneAt, input.effectivenessReviewAt);
	const yesterday = dayKey(previousUtcDay(now));
	const to = period.to < yesterday ? period.to : yesterday;
	return period.from <= to ? { from: period.from, to } : null;
}

/** Each linked control over the review period (so far), and whether the history settles it. */
export function effectivenessCheck(input: EffectivenessInput, histories: ControlHistory[], now: Date): EffectivenessCheck {
	if (input.status !== "action_done" || !input.actionDoneAt || !input.effectivenessReviewAt) {
		return { from: null, to: null, reviewAt: null, due: false, met: false, blocked: "not_done", controls: [] };
	}
	const period = reviewPeriod(input.actionDoneAt, input.effectivenessReviewAt);
	const due = now.getTime() >= input.effectivenessReviewAt.getTime();
	// Only days that have ended: before the review date, the period so far.
	const yesterday = dayKey(previousUtcDay(now));
	const days = dayRange(period.from, period.to < yesterday ? period.to : yesterday);
	const byControl = new Map(histories.map((h) => [h.controlId, h]));
	const controls: ControlEffectiveness[] = input.controlIds.map((controlId) => {
		const recorded = new Map((byControl.get(controlId)?.days ?? []).map((d) => [d.day, d.status]));
		const row: ControlEffectiveness = { controlId, days: days.length, met: 0, gap: 0, notRecorded: 0, other: 0 };
		for (const day of days) {
			const status = recorded.get(day);
			if (!status) row.notRecorded += 1;
			else if (status === "met") row.met += 1;
			else if (status === "gap") row.gap += 1;
			else row.other += 1;
		}
		return row;
	});
	const met = !!controls.length && !!days.length && controls.every((c) => c.met === c.days);
	const blocked: EffectivenessCheck["blocked"] = !input.controlIds.length ? "no_controls" : !due ? "not_due" : met ? null : "not_met";
	return { from: period.from, to: period.to, reviewAt: input.effectivenessReviewAt.toISOString(), due, met: due && met, blocked, controls };
}
