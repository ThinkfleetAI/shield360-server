// SHIELD: management reviews — the workflow. Pure, so every rule is tested
// without a database.
//
//   draft ─hold→ held ─sign_off→ signed_off
//
// Holding records that the meeting took place: its date has come and someone
// attended. Sign-off (by someone with the manage permission, which every
// change needs) records who and when and keeps the input pack as it stood. A
// signed-off review does not change again: only its actions' status moves on,
// and an action may still raise a finding. Anything else is refused.

import getMessage from "@/constants/messages";
import { ACTION_DONE, dayEnded, type ActionStatus, type ReviewStatus, type ReviewStep } from "./types";

type Transition = { from: ReviewStatus; to: ReviewStatus };
export const REVIEW_TRANSITIONS: Record<ReviewStep, Transition> = {
	hold: { from: "draft", to: "held" },
	sign_off: { from: "held", to: "signed_off" },
};

/** Whether the review's details, notes and list of actions may change. */
export const reviewEditable = (status: ReviewStatus) => status !== "signed_off";

export function nextReviewSteps(status: ReviewStatus): ReviewStep[] {
	return (Object.keys(REVIEW_TRANSITIONS) as ReviewStep[]).filter((s) => REVIEW_TRANSITIONS[s].from === status);
}

export type ReviewRefusal = { err: string; status: 400 | 404 | 409 };

/** Applies a step to a review: what to set, or why not. */
export function applyReviewStep(
	state: { status: ReviewStatus; meetingDate: string; attendees: number },
	step: ReviewStep,
	now: Date,
	userId: string
): [ReviewRefusal | null, Record<string, unknown> | null] {
	const m = getMessage();
	const transition = REVIEW_TRANSITIONS[step];
	if (!transition) return [{ err: m.MS_INVALID_ACTION, status: 400 }, null];
	if (state.status !== transition.from) {
		return [{ err: m.MS_ILLEGAL_TRANSITION(m.REVIEW_STEP_LABELS[step] || step, m.REVIEW_STATUS_LABELS[state.status] || state.status), status: 409 }, null];
	}
	if (step === "hold") {
		// The meeting's day has begun: a review cannot be recorded as held before it met.
		if (Date.parse(`${state.meetingDate}T00:00:00.000Z`) > now.getTime()) return [{ err: m.REVIEW_NOT_MET_YET, status: 409 }, null];
		if (state.attendees < 1) return [{ err: m.REVIEW_ATTENDEES_REQUIRED, status: 400 }, null];
		return [null, { status: "held", heldAt: now, heldByUserId: userId }];
	}
	return [null, { status: "signed_off", signedOffAt: now, signedOffByUserId: userId }];
}

/** Whether an action is past its due date and not finished. */
export const actionOverdue = (status: ActionStatus, dueDate: string, now: Date) => !ACTION_DONE.includes(status) && dayEnded(dueDate, now);

/** What an action's status change sets: when it was finished, or that it is not. */
export function actionStatusPatch(status: ActionStatus, now: Date): { status: ActionStatus; completedAt: Date | null } {
	return { status, completedAt: ACTION_DONE.includes(status) ? now : null };
}

/** Whether a finding can be raised from this action. */
export const canRaiseActionFinding = (action: { status: ActionStatus; findingId: string | null }) => !action.findingId && action.status !== "cancelled";
