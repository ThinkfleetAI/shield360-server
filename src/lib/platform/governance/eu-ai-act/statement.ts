// SHIELD: EU AI Act — the statement: every Article with its status.
//
// Pure. Built from the EU AI Act controls the controls engine evaluated, so
// the page, the JSON export and the evidence package say the same thing.
// An Article's status splits the control's met by what stands behind it:
//
//   met             met, with at least one observed check behind it
//   attested        met on the owner's attestation alone
//   partial         a gap or missing evidence, but some check is met
//   gap             a gap, nothing met
//   no_evidence     nothing recorded or observed yet
//   not_applicable  recorded, or derived, as not applicable (with the reason)

import { ATTESTATION_CHECK_ID, type ControlStatusRow, type FrameworkControls } from "@/lib/platform/governance/controls/types";
import { OBLIGATIONS, type Chapter } from "./obligations";
import { EU_AI_ACT_SOURCE, type EuProfile, type ObligationStatus } from "./types";

export type ObligationRow = {
	controlId: string;
	title: string;
	chapter: Chapter | null;
	roles: string[];
	appliesFrom: string | null;
	status: ObligationStatus;
	/** The control's own status, as the controls page shows it. */
	controlStatus: ControlStatusRow["status"];
	/** Why it is not applicable, recorded or derived; empty otherwise. */
	notApplicableReason: string;
	/** Derived from the organisation's roles and systems, when anything was. */
	derived: { applicable: boolean | null; reason: string } | null;
	observedChecks: number;
	attestedOnly: boolean;
	owner: string;
	evidenceRef: string;
	lastReviewedAt: string | null;
	checks: { id: string; status: string; reason: string }[];
};

export type ObligationSummary = Record<ObligationStatus, number> & {
	total: number;
	/** Met, attested or not applicable: nothing left to do for now. */
	covered: number;
	coveredPercent: number;
};

export type EuStatement = {
	schemaVersion: 1;
	generatedAt: string;
	source: typeof EU_AI_ACT_SOURCE;
	disclaimer: string;
	packVersion: string;
	profile: EuProfile;
	summary: ObligationSummary;
	obligations: ObligationRow[];
};

export function obligationStatus(row: Pick<ControlStatusRow, "status" | "checks" | "attestedOnly">): ObligationStatus {
	if (row.status === "not_applicable") return "not_applicable";
	const observed = row.checks.filter((c) => c.id !== ATTESTATION_CHECK_ID);
	if (row.status === "met") return observed.some((c) => c.status === "met") ? "met" : "attested";
	if (row.checks.some((c) => c.status === "met")) return "partial";
	return row.status === "gap" ? "gap" : "no_evidence";
}

export function toObligation(row: ControlStatusRow): ObligationRow {
	const meta = OBLIGATIONS[row.controlId];
	const status = obligationStatus(row);
	const attestation = row.checks.find((c) => c.id === ATTESTATION_CHECK_ID);
	const recordedNa = row.soa?.applicability === "not_applicable";
	return {
		controlId: row.controlId,
		title: row.title,
		chapter: meta?.chapter ?? null,
		roles: meta?.roles ?? [],
		appliesFrom: meta?.appliesFrom ?? null,
		status,
		controlStatus: row.status,
		notApplicableReason: status !== "not_applicable" ? "" : recordedNa ? row.soa?.justification ?? "" : attestation?.status === "not_applicable" ? attestation.reason : "",
		derived: row.derived ?? null,
		observedChecks: row.checks.filter((c) => c.id !== ATTESTATION_CHECK_ID).length,
		attestedOnly: !!row.attestedOnly,
		owner: row.soa?.owner ?? "",
		evidenceRef: row.soa?.evidenceRef ?? "",
		lastReviewedAt: row.soa?.lastReviewedAt ?? null,
		checks: row.checks.map((c) => ({ id: c.id, status: c.status, reason: c.reason })),
	};
}

export function summariseObligations(rows: Pick<ObligationRow, "status">[]): ObligationSummary {
	const out = { met: 0, attested: 0, partial: 0, gap: 0, no_evidence: 0, not_applicable: 0, total: rows.length, covered: 0, coveredPercent: 0 };
	for (const r of rows) out[r.status] += 1;
	out.covered = out.met + out.attested + out.not_applicable;
	out.coveredPercent = out.total ? Math.floor((out.covered / out.total) * 100) : 0;
	return out;
}

export function buildStatement(framework: FrameworkControls, profile: EuProfile, generatedAt: string, disclaimer: string): EuStatement {
	const obligations = framework.controls.map(toObligation);
	return {
		schemaVersion: 1,
		generatedAt,
		source: EU_AI_ACT_SOURCE,
		disclaimer,
		packVersion: framework.version,
		profile,
		summary: summariseObligations(obligations),
		obligations,
	};
}
