// SHIELD: transports — the status workflow. Pure, so every rule is tested
// without a database.
//
//   draft     ─submit→   submitted   (the requester)
//   submitted ─withdraw→ draft       (the requester)
//   submitted ─approve→  approved    (transports.manage, never the requester)
//   submitted ─reject→   rejected    (transports.manage, never the requester; a reason)
//   approved  ─release→  released    (transports.manage)
//   released  ─rollback→ rolled_back (transports.manage; a reason)
//
// Rejected and rolled back are final: a new attempt is a new transport.
// Separation of duties follows AI intake: nobody approves or rejects their
// own transport. Releasing and rolling back apply what a second person has
// already approved, so the person who approved, or the requester holding the
// manage permission, may do it; the release records who did.

import getMessage from "@/constants/messages";
import { MANAGER_ACTIONS, TRANSPORT_LIMITS, type TransportAction, type TransportStatus } from "./types";

type Transition = { from: TransportStatus; to: TransportStatus };

export const TRANSITIONS: Record<TransportAction, Transition> = {
	submit: { from: "draft", to: "submitted" },
	withdraw: { from: "submitted", to: "draft" },
	approve: { from: "submitted", to: "approved" },
	reject: { from: "submitted", to: "rejected" },
	release: { from: "approved", to: "released" },
	rollback: { from: "released", to: "rolled_back" },
};

/** Steps that decide a transport: the requester may never take them. */
export const DECISIONS: readonly TransportAction[] = ["approve", "reject"];

export const isManagerStep = (action: TransportAction) => (MANAGER_ACTIONS as readonly string[]).includes(action);

/** Who is asking: whether they hold the manage permission. */
export type Actor = { userId: string; canManage: boolean; canRequest: boolean };

export type StepRefusal = { err: string; status: 400 | 403 | 409 };

/** Whether this actor may take the step at all, whatever the status. */
export function actorRefusal(action: TransportAction, requesterUserId: string, actor: Actor): StepRefusal | null {
	const m = getMessage();
	const own = actor.userId === requesterUserId;
	if (isManagerStep(action)) {
		if (!actor.canManage) return { err: m.TRANSPORT_MANAGE_NOT_ALLOWED, status: 403 };
		if (own && DECISIONS.includes(action)) return { err: m.TRANSPORT_SELF_APPROVAL, status: 403 };
		return null;
	}
	if (!own) return { err: m.TRANSPORT_NOT_REQUESTER, status: 403 };
	return null;
}

/** The steps this actor may take on a transport in `status`, in workflow order. */
export function nextActions(status: TransportStatus, requesterUserId: string, actor: Actor | null): TransportAction[] {
	if (!actor) return [];
	return (Object.keys(TRANSITIONS) as TransportAction[]).filter(
		(action) => TRANSITIONS[action].from === status && !actorRefusal(action, requesterUserId, actor)
	);
}

export type StepInput = { action: TransportAction; reason?: string };

export type StepPatch = Partial<{
	status: TransportStatus;
	approverUserId: string | null;
	decisionReason: string;
	rollbackReason: string;
	submittedAt: Date | null;
	decidedAt: Date | null;
	releasedAt: Date | null;
	releasedByUserId: string | null;
	rolledBackAt: Date | null;
	rolledBackByUserId: string | null;
}>;

export type Step = { from: TransportStatus; to: TransportStatus; patch: StepPatch };

/**
 * One step on a transport in `status` on behalf of `actor`: who may take it
 * is checked first, then whether the transport is in the status it starts
 * from, then what the step must record.
 */
export function applyStep(
	state: { status: TransportStatus; requesterUserId: string; itemCount: number },
	input: StepInput,
	actor: Actor,
	now: Date
): [StepRefusal | null, Step | null] {
	const m = getMessage();
	const transition = TRANSITIONS[input.action];
	if (!transition) return [{ err: m.TRANSPORT_INVALID_ACTION, status: 400 }, null];
	const who = actorRefusal(input.action, state.requesterUserId, actor);
	if (who) return [who, null];
	if (transition.from !== state.status) {
		return [
			{
				err: m.TRANSPORT_ILLEGAL_TRANSITION(m.TRANSPORT_ACTION_LABELS[input.action] || input.action, m.TRANSPORT_STATUS_LABELS[state.status] || state.status),
				status: 409,
			},
			null,
		];
	}
	const step = (patch: StepPatch): [null, Step] => [null, { from: state.status, to: transition.to, patch: { ...patch, status: transition.to } }];
	const reason = (input.reason ?? "").trim();
	const needsReason = () => reason.length < TRANSPORT_LIMITS.reasonMin || reason.length > TRANSPORT_LIMITS.reason;

	switch (input.action) {
		case "submit":
			if (state.itemCount < 1) return [{ err: m.TRANSPORT_NO_ITEMS, status: 400 }, null];
			return step({ submittedAt: now });
		case "withdraw":
			return step({ submittedAt: null });
		case "approve":
			if (reason.length > TRANSPORT_LIMITS.reason) return [{ err: m.TRANSPORT_REASON_TOO_LONG(TRANSPORT_LIMITS.reason), status: 400 }, null];
			return step({ approverUserId: actor.userId, decidedAt: now, decisionReason: reason });
		case "reject":
			if (needsReason()) return [{ err: m.TRANSPORT_REASON_REQUIRED(TRANSPORT_LIMITS.reasonMin), status: 400 }, null];
			return step({ approverUserId: actor.userId, decidedAt: now, decisionReason: reason });
		case "release":
			return step({ releasedAt: now, releasedByUserId: actor.userId });
		case "rollback":
			if (needsReason()) return [{ err: m.TRANSPORT_REASON_REQUIRED(TRANSPORT_LIMITS.reasonMin), status: 400 }, null];
			return step({ rolledBackAt: now, rolledBackByUserId: actor.userId, rollbackReason: reason });
	}
	return [{ err: m.TRANSPORT_INVALID_ACTION, status: 400 }, null];
}
