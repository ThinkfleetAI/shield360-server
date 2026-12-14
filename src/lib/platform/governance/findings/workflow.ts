// SHIELD: findings — the status workflow. Pure, so every rule is tested
// without a database.
//
//   open ─contain→ contained ─record_root_cause→ root_cause_recorded
//     ─plan_action→ action_planned ─complete_action→ action_done
//     ─verify_effectiveness→ effectiveness_verified ─close→ closed
//
//   open | contained | root_cause_recorded | action_planned ─accept→ accepted
//   accepted ─reopen→ open
//   action_done ─verify_effectiveness (manual, not effective)→ action_planned
//
// Each step needs what it records: the containment, the root cause, the
// action (and an owner to carry it out), a justification and an approver to
// accept the finding as a risk. Completing the action schedules the
// effectiveness review. The action can be judged effective from the control
// history only once that date has passed and every linked control was met on
// every day since the action was done (effectiveness.ts); otherwise a reviewer
// records a judgement with a reason. Only an effective action lets the
// finding close. Anything else is refused with what is wrong.

import getMessage from "@/constants/messages";
import {
	FINDING_LIMITS,
	type EffectivenessBasis,
	type EffectivenessCheck,
	type FindingAction,
	type FindingStatus,
} from "./types";

const DAY_MS = 86_400_000;

type Transition = { from: readonly FindingStatus[]; to: FindingStatus };

/** Where each action may start and where it leads. verify_effectiveness may also lead back to action_planned. */
export const TRANSITIONS: Record<FindingAction, Transition> = {
	contain: { from: ["open"], to: "contained" },
	record_root_cause: { from: ["contained"], to: "root_cause_recorded" },
	plan_action: { from: ["root_cause_recorded"], to: "action_planned" },
	complete_action: { from: ["action_planned"], to: "action_done" },
	verify_effectiveness: { from: ["action_done"], to: "effectiveness_verified" },
	close: { from: ["effectiveness_verified"], to: "closed" },
	accept: { from: ["open", "contained", "root_cause_recorded", "action_planned"], to: "accepted" },
	reopen: { from: ["accepted"], to: "open" },
};

/** The actions a finding in `status` can take next, in workflow order. */
export function nextActions(status: FindingStatus): FindingAction[] {
	return (Object.keys(TRANSITIONS) as FindingAction[]).filter((a) => TRANSITIONS[a].from.includes(status));
}

/** Whether the details (title, severity, owner, due date, links) may still change. */
export const detailsEditable = (status: FindingStatus) => status !== "closed";

/** What an action carries, already read and cleaned (input.ts). */
export type ActionInput = {
	action: FindingAction;
	containment?: string;
	rootCause?: string;
	actionPlan?: string;
	reviewDays?: number;
	basis?: EffectivenessBasis;
	effective?: boolean;
	reason?: string;
	justification?: string;
	approver?: string;
};

/** The parts of a finding the workflow reads. */
export type WorkflowState = {
	status: FindingStatus;
	owner: string;
	controlIds: string[];
	actionDoneAt: Date | null;
	effectivenessReviewAt: Date | null;
};

/** The columns a step sets. */
export type WorkflowPatch = Partial<{
	status: FindingStatus;
	containment: string;
	rootCause: string;
	actionPlan: string;
	actionDoneAt: Date | null;
	effectivenessReviewAt: Date | null;
	effectivenessBasis: EffectivenessBasis | null;
	effectivenessReason: string;
	acceptanceJustification: string;
	acceptanceApprover: string;
	closedAt: Date | null;
}>;

export type WorkflowRefusal = { err: string; status: 400 | 409 };
export type WorkflowStep = { to: FindingStatus; patch: WorkflowPatch; changed: string[]; basis: EffectivenessBasis | null };

const startOfUtcDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

/**
 * When the effectiveness review falls due: the start of the UTC day after the
 * review period, so the period's last day has ended (and been recorded by the
 * daily history job) before the action is judged.
 */
export function effectivenessReviewDate(actionDoneAt: Date, reviewDays: number): Date {
	return new Date(startOfUtcDay(actionDoneAt).getTime() + (reviewDays + 1) * DAY_MS);
}

/**
 * Applies one action to a finding. `effectiveness` is what the control history
 * says (effectiveness.ts), needed only for a judgement from history.
 */
export function applyAction(
	state: WorkflowState,
	input: ActionInput,
	now: Date,
	effectiveness: EffectivenessCheck | null = null
): [WorkflowRefusal | null, WorkflowStep | null] {
	const m = getMessage();
	const transition = TRANSITIONS[input.action];
	if (!transition) return [{ err: m.FINDING_INVALID_ACTION, status: 400 }, null];
	if (!transition.from.includes(state.status)) {
		return [{ err: m.FINDING_ILLEGAL_TRANSITION(m.FINDING_ACTION_LABELS[input.action] || input.action, m.FINDING_STATUS_LABELS[state.status] || state.status), status: 409 }, null];
	}
	const required = (value: string | undefined, error: string): WorkflowRefusal | null => (value && value.trim() ? null : { err: error, status: 400 });
	const step = (patch: WorkflowPatch, basis: EffectivenessBasis | null = null, to: FindingStatus = transition.to): [null, WorkflowStep] => [
		null,
		{ to, patch: { ...patch, status: to }, changed: Object.keys(patch), basis },
	];

	switch (input.action) {
		case "contain": {
			const refusal = required(input.containment, m.FINDING_CONTAINMENT_REQUIRED);
			return refusal ? [refusal, null] : step({ containment: input.containment!.trim() });
		}
		case "record_root_cause": {
			const refusal = required(input.rootCause, m.FINDING_ROOT_CAUSE_REQUIRED);
			return refusal ? [refusal, null] : step({ rootCause: input.rootCause!.trim() });
		}
		case "plan_action": {
			const refusal = required(input.actionPlan, m.FINDING_ACTION_PLAN_REQUIRED) || required(state.owner, m.FINDING_OWNER_REQUIRED);
			return refusal ? [refusal, null] : step({ actionPlan: input.actionPlan!.trim() });
		}
		case "complete_action": {
			const days = input.reviewDays ?? FINDING_LIMITS.reviewDaysDefault;
			return step({ actionDoneAt: now, effectivenessReviewAt: effectivenessReviewDate(now, days), effectivenessBasis: null, effectivenessReason: "" });
		}
		case "verify_effectiveness": {
			if (input.basis === "manual") {
				const reason = (input.reason ?? "").trim();
				if (reason.length < FINDING_LIMITS.reasonMinLength) return [{ err: m.FINDING_REASON_REQUIRED(FINDING_LIMITS.reasonMinLength), status: 400 }, null];
				if (typeof input.effective !== "boolean") return [{ err: m.FINDING_EFFECTIVE_REQUIRED, status: 400 }, null];
				if (!input.effective) {
					// Not effective: the action goes back to be planned again; the reason is kept.
					return step(
						{ actionDoneAt: null, effectivenessReviewAt: null, effectivenessBasis: "manual", effectivenessReason: reason },
						"manual",
						"action_planned"
					);
				}
				return step({ effectivenessBasis: "manual", effectivenessReason: reason }, "manual");
			}
			if (input.basis !== "history") return [{ err: m.FINDING_INVALID_FIELD("basis"), status: 400 }, null];
			if (!effectiveness || effectiveness.blocked) {
				return [{ err: m.FINDING_EFFECTIVENESS_BLOCKED[effectiveness?.blocked ?? "not_done"] ?? m.FINDING_EFFECTIVENESS_BLOCKED.not_done, status: 409 }, null];
			}
			return step({ effectivenessBasis: "history", effectivenessReason: "" }, "history");
		}
		case "close":
			return step({ closedAt: now });
		case "accept": {
			const refusal = required(input.justification, m.FINDING_JUSTIFICATION_REQUIRED) || required(input.approver, m.FINDING_APPROVER_REQUIRED);
			return refusal ? [refusal, null] : step({ acceptanceJustification: input.justification!.trim(), acceptanceApprover: input.approver!.trim() });
		}
		case "reopen":
			return step({});
	}
	return [{ err: m.FINDING_INVALID_ACTION, status: 400 }, null];
}
