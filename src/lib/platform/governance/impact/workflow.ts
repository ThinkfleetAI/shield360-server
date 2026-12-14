// SHIELD: AI system impact assessments — the workflow. Pure.
//
//   draft      update the sections, refresh the facts, submit for review
//   in_review  return to draft, or approve (someone other than its author)
//   approved   final; superseded when a later version of the asset is approved
//
// Submitting needs every judgement made: the purpose, who is affected, at
// least one harm rated, the residual risk, the oversight, the societal impact
// and the decision. Approving needs the permission (checked by the route) and
// an approver who neither started nor submitted the version: nobody signs off
// their own assessment.

import getMessage from "@/constants/messages";
import type { AssessmentAction, AssessmentStatus, HumanSections, SectionField } from "./types";

export type WorkflowRefusal = { err: string; status: 400 | 403 | 409 };

export type WorkflowState = {
	status: AssessmentStatus;
	createdByUserId: string | null;
	submittedByUserId: string | null;
	sections: HumanSections;
};

export type Step = { to: AssessmentStatus; patch: Record<string, unknown>; changed: string[] };

const ALLOWED: Record<AssessmentStatus, readonly AssessmentAction[]> = {
	draft: ["update", "refresh_facts", "submit"],
	in_review: ["return", "approve"],
	approved: [],
	superseded: [],
};

/** The steps open to an assessment in this status. */
export function nextActions(status: AssessmentStatus): AssessmentAction[] {
	return [...ALLOWED[status]];
}

/** The judgements still missing before the version can be submitted. */
export function missingSections(s: HumanSections): SectionField[] {
	const missing: SectionField[] = [];
	if (!s.purpose.trim()) missing.push("purpose");
	if (!s.affectedGroups.length) missing.push("affectedGroups");
	if (!s.harms.length) missing.push("harms");
	if (!s.residualRisk) missing.push("residualRisk");
	if (!s.oversight) missing.push("oversight");
	if (!s.societalImpact) missing.push("societalImpact");
	if (!s.decision) missing.push("decision");
	return missing;
}

/** Whether this person may approve: never the one who started or submitted the version. */
export function mayApprove(state: Pick<WorkflowState, "createdByUserId" | "submittedByUserId">, actorUserId: string): boolean {
	return actorUserId !== state.createdByUserId && actorUserId !== state.submittedByUserId;
}

/**
 * Applies one step of the workflow (not an update or a refresh, which only
 * change content). Returns the new status, the fields the step stamps and
 * their names, or why it is refused.
 */
export function applyStep(
	state: WorkflowState,
	action: "submit" | "return" | "approve",
	actorUserId: string,
	now: Date,
	extra: { nextReviewDate?: string } = {}
): [WorkflowRefusal | null, Step | null] {
	const m = getMessage();
	if (!ALLOWED[state.status].includes(action)) return [{ err: m.IMPACT_STEP_NOT_ALLOWED(m.IMPACT_STATUS_LABELS[state.status] || state.status), status: 409 }, null];
	switch (action) {
		case "submit": {
			const missing = missingSections(state.sections);
			if (missing.length) return [{ err: m.IMPACT_INCOMPLETE(missing.map((f) => m.IMPACT_SECTION_NAMES[f] || f).join(", ")), status: 400 }, null];
			return [null, { to: "in_review", patch: { status: "in_review", submittedByUserId: actorUserId, submittedAt: now }, changed: ["submittedAt"] }];
		}
		case "return":
			return [null, { to: "draft", patch: { status: "draft", submittedByUserId: null, submittedAt: null }, changed: [] }];
		case "approve": {
			if (!mayApprove(state, actorUserId)) return [{ err: m.IMPACT_SELF_APPROVAL, status: 403 }, null];
			if (!extra.nextReviewDate) return [{ err: m.IMPACT_INVALID_NEXT_REVIEW(0), status: 400 }, null];
			return [
				null,
				{
					to: "approved",
					patch: { status: "approved", approvedByUserId: actorUserId, approvedAt: now, nextReviewDate: new Date(`${extra.nextReviewDate}T00:00:00.000Z`), factsFrozenAt: now },
					changed: ["approvedAt", "nextReviewDate", "factsFrozenAt"],
				},
			];
		}
	}
}

/** Whether the sections and facts may change in this status. */
export const editable = (status: AssessmentStatus) => status === "draft";
