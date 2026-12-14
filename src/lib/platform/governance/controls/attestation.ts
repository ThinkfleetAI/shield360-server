// SHIELD: Statement of Applicability — the attestation check.
//
// Pure. What a person recorded about one control of an attestable framework
// (ISO/IEC 42001), read as a check like the observed ones:
//
//   undecided                    no evidence: nobody has said whether it applies
//   not applicable               not applicable: the control leaves the status,
//                                and the justification is shown
//   applicable, owner, evidence
//     and a review within cadence  met
//   applicable, anything missing   gap, naming what is missing
//     or the review overdue
//
// Nothing is ever marked not applicable on a person's behalf.

import getMessage from "@/constants/messages";
import { ATTESTATION_CHECK_ID, SOA_LIMITS, type CheckResult, type SoaEntry } from "./types";
import type { GovernancePolicyFramework } from "@/types/governance-report";

const DAY_MS = 86_400_000;

/** The entry a control has before anyone records one. */
export function emptySoaEntry(framework: GovernancePolicyFramework, controlId: string): SoaEntry {
	return {
		framework,
		controlId,
		applicability: "undecided",
		justification: "",
		owner: "",
		evidenceRef: "",
		reviewCadenceDays: SOA_LIMITS.defaultCadenceDays,
		lastReviewedAt: null,
		reviewedBy: "",
		reviewDueAt: null,
		updatedAt: null,
	};
}

/** When the next review is due: the last review plus the cadence; null when never reviewed. */
export function reviewDueAt(lastReviewedAt: string | Date | null, cadenceDays: number): string | null {
	if (!lastReviewedAt) return null;
	const t = new Date(lastReviewedAt).getTime();
	if (!Number.isFinite(t)) return null;
	return new Date(t + cadenceDays * DAY_MS).toISOString();
}

/** The attestation check for one control. `entry` undefined: nothing recorded; `available` false: entries could not be read. */
export function attestationCheck(
	framework: GovernancePolicyFramework,
	entry: SoaEntry | undefined,
	now: Date,
	available = true
): CheckResult {
	const m = getMessage();
	const base = {
		id: ATTESTATION_CHECK_ID,
		title: m.CONTROLS_CHECK_TITLES[ATTESTATION_CHECK_ID] || ATTESTATION_CHECK_ID,
		period: { start: entry?.lastReviewedAt ?? now.toISOString(), end: now.toISOString() },
		sources: ["soa" as const],
		evidence: [{ label: m.CONTROLS_LINK_SOA, href: `/compliance/controls?view=applicability&framework=${framework}` }],
	};
	if (!available) return { ...base, status: "no_evidence", reason: m.CONTROLS_REASON_UNAVAILABLE, counts: {} };
	if (!entry || entry.applicability === "undecided") {
		return { ...base, status: "no_evidence", reason: m.SOA_REASON_UNDECIDED, counts: {} };
	}
	if (entry.applicability === "not_applicable") {
		return { ...base, status: "not_applicable", reason: m.SOA_REASON_NOT_APPLICABLE(entry.justification), counts: {} };
	}
	const due = reviewDueAt(entry.lastReviewedAt, entry.reviewCadenceDays);
	const overdue = !!due && Date.parse(due) < now.getTime();
	const counts: Record<string, number> = { reviewCadenceDays: entry.reviewCadenceDays };
	if (overdue) counts.overdueDays = Math.floor((now.getTime() - Date.parse(due!)) / DAY_MS);

	const problems: string[] = [];
	const missing: string[] = [];
	if (!entry.owner.trim()) missing.push(m.SOA_MISSING_OWNER);
	if (!entry.evidenceRef.trim()) missing.push(m.SOA_MISSING_EVIDENCE);
	if (missing.length) problems.push(m.SOA_REASON_MISSING(missing.join(", ")));
	if (!entry.lastReviewedAt) problems.push(m.SOA_REASON_NEVER_REVIEWED);
	else if (overdue) problems.push(m.SOA_REASON_OVERDUE(due!.slice(0, 10), entry.reviewCadenceDays));
	if (problems.length) return { ...base, status: "gap", reason: problems.join(" "), counts };
	return { ...base, status: "met", reason: m.SOA_REASON_MET(entry.lastReviewedAt!.slice(0, 10), due!.slice(0, 10)), counts };
}

/**
 * SHIELD: EU AI Act — the attestation check of a control nobody decided on
 * that cannot apply, from the organisation's roles and systems. Not
 * applicable, with the reason, until a person records otherwise.
 */
export function derivedNotApplicableCheck(framework: GovernancePolicyFramework, reason: string, now: Date): CheckResult {
	const m = getMessage();
	return {
		id: ATTESTATION_CHECK_ID,
		title: m.CONTROLS_CHECK_TITLES[ATTESTATION_CHECK_ID] || ATTESTATION_CHECK_ID,
		period: { start: now.toISOString(), end: now.toISOString() },
		sources: ["soa", "eu_ai_act"],
		evidence: [{ label: m.CONTROLS_LINK_SOA, href: `/compliance/controls?view=applicability&framework=${framework}` }],
		status: "not_applicable",
		reason: m.SOA_REASON_DERIVED_NOT_APPLICABLE(reason),
		counts: {},
	};
}
