// SHIELD: AI intake — the status workflow. Pure, so every rule is tested
// without a database.
//
//   submitted ─start_review→ in_review
//   submitted | in_review ─request_info→ more_info ─respond→ submitted
//   submitted | in_review ─approve→ approved     (rating, owner, expiry; conditions)
//   submitted | in_review | more_info ─reject→ rejected      (reason)
//   submitted | in_review | more_info ─withdraw→ withdrawn  (the requester)
//
// Approved, rejected and withdrawn are final: a new need is a new request.
// Reviewer steps need intake.manage and are refused to the requester
// (separation of duties: nobody decides their own request). Requester steps
// are the requester's alone. Who may act is decided here; the routes only
// supply who is asking.

import getMessage from "@/constants/messages";
import { RISK_RATINGS, type RiskRating } from "@/lib/platform/governance/inventory/types";
import { INTAKE_LIMITS, REVIEW_ACTIONS, type IntakeAction, type IntakeStatus, type RequesterAction, type ReviewAction } from "./types";

const DAY_MS = 86_400_000;

type Transition = { from: readonly IntakeStatus[]; to: IntakeStatus | null };

/** Where each step may start and where it leads; null keeps the status (a change of details). */
export const TRANSITIONS: Record<IntakeAction, Transition> = {
	start_review: { from: ["submitted"], to: "in_review" },
	request_info: { from: ["submitted", "in_review"], to: "more_info" },
	respond: { from: ["more_info"], to: "submitted" },
	approve: { from: ["submitted", "in_review"], to: "approved" },
	reject: { from: ["submitted", "in_review", "more_info"], to: "rejected" },
	withdraw: { from: ["submitted", "in_review", "more_info"], to: "withdrawn" },
	update: { from: ["submitted", "more_info"], to: null },
};

export const isReviewStep = (action: IntakeAction): action is ReviewAction => (REVIEW_ACTIONS as readonly string[]).includes(action);

/** Who is asking: whether they may review, and whether the request is theirs. */
export type Actor = { userId: string; canReview: boolean };

/** The steps this actor may take on a request in `status`, in workflow order. */
export function nextActions(status: IntakeStatus, requesterUserId: string, actor: Actor | null): IntakeAction[] {
	if (!actor) return [];
	const own = actor.userId === requesterUserId;
	return (Object.keys(TRANSITIONS) as IntakeAction[]).filter((action) => {
		if (!TRANSITIONS[action].from.includes(status)) return false;
		return isReviewStep(action) ? actor.canReview && !own : own;
	});
}

/** What a step carries, already read and cleaned (input.ts). */
export type StepInput = {
	action: ReviewAction | Exclude<RequesterAction, "update">;
	question?: string;
	answer?: string;
	riskRating?: RiskRating;
	owner?: string;
	conditions?: string;
	/** yyyy-mm-dd: the day the approval lapses. */
	expiresOn?: string;
	reason?: string;
	/** Raise an AI risk when approving at high risk. */
	raiseRisk?: boolean;
};

export type StepPatch = Partial<{
	status: IntakeStatus;
	infoQuestion: string;
	infoAnswer: string;
	riskRating: RiskRating | null;
	owner: string;
	conditions: string;
	decisionExpiresAt: Date | null;
	rejectionReason: string;
	reviewerUserId: string | null;
	decidedAt: Date | null;
}>;

export type StepRefusal = { err: string; status: 400 | 403 | 409 };
export type Step = { to: IntakeStatus; patch: StepPatch; changed: string[] };

/** The end of a UTC day given as yyyy-mm-dd, or null for anything else. */
export function endOfDay(value: string | undefined): Date | null {
	if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
	const start = Date.parse(`${value}T00:00:00.000Z`);
	if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== value) return null;
	return new Date(start + DAY_MS - 1);
}

/** Who may take a step: a reviewer step needs the permission and is never the requester's; a requester step is only theirs. */
export function actorRefusal(action: IntakeAction, requesterUserId: string, actor: Actor): StepRefusal | null {
	const m = getMessage();
	if (isReviewStep(action)) {
		if (!actor.canReview) return { err: m.INTAKE_REVIEW_NOT_ALLOWED, status: 403 };
		if (actor.userId === requesterUserId) return { err: m.INTAKE_SELF_REVIEW, status: 403 };
		return null;
	}
	if (actor.userId !== requesterUserId) return { err: m.INTAKE_NOT_REQUESTER, status: 403 };
	return null;
}

/**
 * Applies one step to a request in `status` on behalf of `actor`. Who may take
 * it is checked first, then whether the request is in a status it may start
 * from, then what the step must record.
 */
export function applyStep(
	state: { status: IntakeStatus; requesterUserId: string; screening?: "clear" | "flagged" | "missing" },
	input: StepInput,
	actor: Actor,
	now: Date
): [StepRefusal | null, Step | null] {
	const m = getMessage();
	const transition = TRANSITIONS[input.action];
	if (!transition || !transition.to) return [{ err: m.INTAKE_INVALID_ACTION, status: 400 }, null];
	const who = actorRefusal(input.action, state.requesterUserId, actor);
	if (who) return [who, null];
	if (!transition.from.includes(state.status)) {
		return [{ err: m.INTAKE_ILLEGAL_TRANSITION(m.INTAKE_ACTION_LABELS[input.action] || input.action, m.INTAKE_STATUS_LABELS[state.status] || state.status), status: 409 }, null];
	}
	const to = transition.to;
	const step = (patch: StepPatch): [null, Step] => [null, { to, patch: { ...patch, status: to }, changed: Object.keys(patch) }];
	const text = (value: string | undefined) => (value ?? "").trim();

	switch (input.action) {
		case "start_review":
			return step({ reviewerUserId: actor.userId });
		case "request_info": {
			const question = text(input.question);
			if (!question) return [{ err: m.INTAKE_QUESTION_REQUIRED, status: 400 }, null];
			return step({ infoQuestion: question, infoAnswer: "", reviewerUserId: actor.userId });
		}
		case "respond": {
			const answer = text(input.answer);
			if (!answer) return [{ err: m.INTAKE_ANSWER_REQUIRED, status: 400 }, null];
			return step({ infoAnswer: answer });
		}
		case "approve": {
			// SHIELD: EU AI Act Art. 5 — a use the screening flagged as a prohibited
			// practice cannot be approved, nor one nobody screened yet.
			if (state.screening === "flagged") return [{ err: m.INTAKE_PROHIBITED_FLAGGED, status: 409 }, null];
			if (state.screening === "missing") return [{ err: m.INTAKE_SCREENING_MISSING, status: 409 }, null];
			if (!input.riskRating || !(RISK_RATINGS as readonly string[]).includes(input.riskRating)) return [{ err: m.INTAKE_RATING_REQUIRED, status: 400 }, null];
			const owner = text(input.owner);
			if (!owner) return [{ err: m.INTAKE_OWNER_REQUIRED, status: 400 }, null];
			const expires = endOfDay(input.expiresOn);
			if (!expires || expires.getTime() <= now.getTime() || expires.getTime() > now.getTime() + INTAKE_LIMITS.expiryMaxDays * DAY_MS) {
				return [{ err: m.INTAKE_EXPIRY_REQUIRED(INTAKE_LIMITS.expiryMaxDays), status: 400 }, null];
			}
			return step({ riskRating: input.riskRating, owner, conditions: text(input.conditions), decisionExpiresAt: expires, rejectionReason: "", reviewerUserId: actor.userId, decidedAt: now });
		}
		case "reject": {
			const reason = text(input.reason);
			if (reason.length < INTAKE_LIMITS.reasonMin) return [{ err: m.INTAKE_REASON_REQUIRED(INTAKE_LIMITS.reasonMin), status: 400 }, null];
			return step({ rejectionReason: reason, conditions: "", decisionExpiresAt: null, reviewerUserId: actor.userId, decidedAt: now });
		}
		case "withdraw":
			return step({});
	}
	return [{ err: m.INTAKE_INVALID_ACTION, status: 400 }, null];
}

/** The day an approval would lapse if granted for the requested duration: yyyy-mm-dd. */
export function suggestedExpiry(requestedDays: number, now: Date): string {
	const days = Math.min(Math.max(requestedDays, INTAKE_LIMITS.daysMin), INTAKE_LIMITS.daysMax);
	return new Date(now.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}
