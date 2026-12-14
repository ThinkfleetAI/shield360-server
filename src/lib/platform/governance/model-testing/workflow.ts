// SHIELD: model testing — a validation's sign-off. Pure.
//
//   draft      change it, submit it for sign-off, or delete it
//   in_review  return it to draft, or sign it off (someone else)
//   signed_off final: a later test is a new record
//
// Submitting needs the test described: its date, why it was run, the
// validation method, who performed it, what it covered, the results and the
// decision — and, when they apply, what "other" covered, the proxy analysis,
// and what the material differences were. Signing off needs the permission
// (checked by the route) and a person who neither created nor submitted the
// record: the separation of duties AI intake keeps.

import getMessage from "@/constants/messages";
import type { ValidationAction, ValidationFields, ValidationStatus } from "./types";

export type WorkflowRefusal = { err: string; status: 400 | 403 | 409 };

const ALLOWED: Record<ValidationStatus, readonly ValidationAction[]> = {
	draft: ["submit"],
	in_review: ["return", "sign_off"],
	signed_off: [],
};

export function nextActions(status: ValidationStatus): ValidationAction[] {
	return [...ALLOWED[status]];
}

/** Whether the record's fields may change in this status. */
export const editable = (status: ValidationStatus) => status === "draft";

/** The fields still missing before the record can be submitted. */
export function missingFields(v: ValidationFields): string[] {
	const missing: string[] = [];
	if (!v.validatedOn) missing.push("validatedOn");
	if (!v.performedBy.trim()) missing.push("performedBy");
	if (!v.scope.length) missing.push("scope");
	if (v.scope.includes("other") && !v.scopeOther.trim()) missing.push("scopeOther");
	if (v.scope.includes("proxy_analysis") && (!v.proxy || !v.proxy.variables.length || !v.proxy.method.trim())) missing.push("proxy");
	if (!v.results.trim()) missing.push("results");
	if (v.materialDifferences && !v.materialDifferencesNotes.trim()) missing.push("materialDifferencesNotes");
	if (!v.decision) missing.push("decision");
	return missing;
}

/** Never the person who created or submitted the record. */
export function maySignOff(state: { createdByUserId: string | null; submittedByUserId: string | null }, actorUserId: string): boolean {
	return actorUserId !== state.createdByUserId && actorUserId !== state.submittedByUserId;
}

export type Step = { to: ValidationStatus; patch: Record<string, unknown> };

export function applyStep(
	state: { status: ValidationStatus; createdByUserId: string | null; submittedByUserId: string | null; fields: ValidationFields },
	action: ValidationAction,
	actorUserId: string,
	now: Date,
	notes = ""
): [WorkflowRefusal | null, Step | null] {
	const m = getMessage();
	if (!ALLOWED[state.status].includes(action)) return [{ err: m.MODEL_TESTING_STEP_NOT_ALLOWED(m.MODEL_TESTING_STATUS_LABELS[state.status] || state.status), status: 409 }, null];
	switch (action) {
		case "submit": {
			const missing = missingFields(state.fields);
			if (missing.length) return [{ err: m.MODEL_TESTING_INCOMPLETE(missing.map((f) => m.MODEL_TESTING_FIELD_LABELS[f] || f).join(", ")), status: 400 }, null];
			return [null, { to: "in_review", patch: { status: "in_review", submittedByUserId: actorUserId, submittedAt: now } }];
		}
		case "return":
			return [null, { to: "draft", patch: { status: "draft", submittedByUserId: null, submittedAt: null } }];
		case "sign_off":
			if (!maySignOff(state, actorUserId)) return [{ err: m.MODEL_TESTING_SELF_SIGN_OFF, status: 403 }, null];
			return [null, { to: "signed_off", patch: { status: "signed_off", signedOffByUserId: actorUserId, signedOffAt: now, signOffNotes: notes } }];
	}
}
