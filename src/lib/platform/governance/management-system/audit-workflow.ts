// SHIELD: internal audits — the workflow and the independence rule. Pure, so
// every rule is tested without a database.
//
//   planned ─start→ in_progress ─report→ reported
//
// While planned, the details (title, scope, criteria, planned date, lead
// auditor) may change. Starting needs a lead auditor. While in progress, the
// conclusion for each control in scope and the summary are recorded.
// Reporting needs a conclusion for every control in scope ("not audited" is
// one) and a summary of the results; after that nothing changes but the
// findings raised from its nonconformities. Anything else is refused with
// what is wrong.
//
// Independence (clause 9.2.2: auditors are objective and impartial): the lead
// auditor must not own a control in scope (its Statement of Applicability
// owner) or a finding about one. Owners are free text, so the match is on the
// lead auditor's name and email, as the person export matches people. A
// conflict is a warning: the audit can go ahead with a recorded reason.

import getMessage from "@/constants/messages";
import type { PolicyPack } from "@/lib/platform/governance/policy-packs";
import { AUDITED, MS_LIMITS, NONCONFORMITIES, emptyConclusionCounts, type AuditStatus, type AuditStep, type Conclusion, type ConclusionCounts } from "./types";

type Transition = { from: AuditStatus; to: AuditStatus };
export const AUDIT_TRANSITIONS: Record<AuditStep, Transition> = {
	start: { from: "planned", to: "in_progress" },
	report: { from: "in_progress", to: "reported" },
};

export const auditDetailsEditable = (status: AuditStatus) => status === "planned";
export const conclusionsEditable = (status: AuditStatus) => status === "in_progress";

/** The next step an audit can take. */
export function nextAuditSteps(status: AuditStatus): AuditStep[] {
	return (Object.keys(AUDIT_TRANSITIONS) as AuditStep[]).filter((s) => AUDIT_TRANSITIONS[s].from === status);
}

/** The controls in scope: those listed, or every control of the framework when none are. */
export function controlsInScope(pack: PolicyPack | null, controlIds: string[]): { controlId: string; title: string }[] {
	if (!pack) return [];
	const all = pack.controls.map((c) => ({ controlId: c.control_id, title: c.title }));
	if (!controlIds.length) return all;
	const wanted = new Set(controlIds);
	return all.filter((c) => wanted.has(c.controlId));
}

export type AuditRefusal = { err: string; status: 400 | 409; conflicts?: string[] };

export type AuditStepState = {
	status: AuditStatus;
	leadAuditorUserId: string | null;
	leadAuditorName: string;
	/** Conflicts found now, and the reason already recorded for going ahead. */
	conflicts: string[];
	overrideReason: string;
	inScope: string[];
	concluded: Map<string, Conclusion>;
	summary: string;
};

/**
 * Applies a step. Returns what to set: the status and when (and by whom) it
 * moved. `overrideReason` is the one sent with the step, if any.
 */
export function applyAuditStep(
	state: AuditStepState,
	step: AuditStep,
	input: { overrideReason?: string; summary?: string },
	now: Date,
	userId: string
): [AuditRefusal | null, Record<string, unknown> | null] {
	const m = getMessage();
	const transition = AUDIT_TRANSITIONS[step];
	if (!transition) return [{ err: m.MS_INVALID_ACTION, status: 400 }, null];
	if (state.status !== transition.from) {
		return [{ err: m.MS_ILLEGAL_TRANSITION(m.AUDIT_STEP_LABELS[step] || step, m.AUDIT_STATUS_LABELS[state.status] || state.status), status: 409 }, null];
	}
	if (step === "start") {
		if (!state.leadAuditorUserId && !state.leadAuditorName.trim()) return [{ err: m.AUDIT_LEAD_REQUIRED, status: 400 }, null];
		const reason = (input.overrideReason ?? state.overrideReason).trim();
		const refusal = independenceRefusal(state.conflicts, reason);
		if (refusal) return [refusal, null];
		const patch: Record<string, unknown> = { status: "in_progress", startedAt: now, startedByUserId: userId, independenceConflicts: state.conflicts };
		if (input.overrideReason !== undefined) patch.independenceOverrideReason = state.conflicts.length ? reason : "";
		return [null, patch];
	}
	// report
	const summary = (input.summary ?? state.summary).trim();
	if (!summary) return [{ err: m.AUDIT_SUMMARY_REQUIRED, status: 400 }, null];
	const missing = state.inScope.filter((c) => !state.concluded.has(c));
	if (missing.length) return [{ err: m.AUDIT_CONCLUSIONS_MISSING(missing.length, missing.slice(0, 5).join(", ")), status: 409 }, null];
	return [null, { status: "reported", reportedAt: now, reportedByUserId: userId, summary }];
}

/** Refuses a lead auditor who owns something in scope unless a long enough reason is recorded. */
export function independenceRefusal(conflicts: string[], reason: string): AuditRefusal | null {
	if (!conflicts.length) return null;
	if (reason.trim().length >= MS_LIMITS.overrideReasonMin) return null;
	return { err: getMessage().AUDIT_INDEPENDENCE_CONFLICT(conflicts.length, MS_LIMITS.overrideReasonMin), status: 409, conflicts };
}

/**
 * What the lead auditor owns in scope: controls whose Statement of
 * Applicability owner names them, and findings about controls in scope that
 * they own. `names` says whether a piece of free text names the lead auditor.
 */
export function independenceConflicts(
	names: (text: string) => boolean,
	inScope: string[],
	soaOwners: { controlId: string; owner: string }[],
	findings: { id: string; owner: string; controlIds: string[] }[]
): string[] {
	const scope = new Set(inScope);
	const out: string[] = [];
	for (const s of soaOwners) if (scope.has(s.controlId) && names(s.owner)) out.push(`control:${s.controlId}`);
	for (const f of findings) if (f.controlIds.some((c) => scope.has(c)) && names(f.owner)) out.push(`finding:${f.id}`);
	return Array.from(new Set(out)).sort();
}

/** Whether a finding can be raised from this conclusion now. */
export function canRaiseFinding(status: AuditStatus, conclusion: { conclusion: Conclusion; findingId: string | null } | undefined): boolean {
	return (status === "in_progress" || status === "reported") && !!conclusion && NONCONFORMITIES.includes(conclusion.conclusion) && !conclusion.findingId;
}

export function countConclusions(conclusions: { conclusion: Conclusion }[]): ConclusionCounts {
	const counts = emptyConclusionCounts();
	for (const c of conclusions) counts[c.conclusion] += 1;
	return counts;
}

/** Whether a conclusion counts as the control having been audited. */
export const wasAudited = (conclusion: Conclusion) => AUDITED.includes(conclusion);

/** The severity a finding raised from a conclusion starts with. */
export const severityFor = (conclusion: Conclusion) => (conclusion === "major_nc" ? "high" : "medium");
