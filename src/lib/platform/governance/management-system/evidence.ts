// SHIELD: internal audits and management reviews in the evidence package.
// Pure.
//
//   internal-audits.json / .csv      audits planned or reported in the period, with every conclusion
//   management-reviews.json / .csv   reviews that met in the period, with their decisions and actions,
//                                    and the input pack kept at sign-off
//
// People type the text columns, so a leading = + - @ is defused as in the
// controls export (controls/csv.ts).

import { controlsCsvField } from "@/lib/platform/governance/controls/csv";
import type { InputPack } from "./input-pack";
import { inPeriod } from "./input-pack";
import type { InternalAuditDetail, ManagementReviewView, ReviewActionView } from "./types";

export type EvidenceAudit = InternalAuditDetail;
export type EvidenceReview = ManagementReviewView & { actions: ReviewActionView[]; inputPack: InputPack | null };

/** Audits planned or reported in the period. */
export const auditsInPeriod = (audits: EvidenceAudit[], from: string, to: string) => audits.filter((a) => inPeriod(a.plannedDate, from, to) || inPeriod(a.reportedAt, from, to));
/** Reviews that met in the period. */
export const reviewsInPeriod = (reviews: EvidenceReview[], from: string, to: string) => reviews.filter((r) => inPeriod(r.meetingDate, from, to));

const csv = (header: string[], rows: (string | number | null)[][]) =>
	// BOM, so Excel reads the file as UTF-8 rather than the local code page.
	"﻿" + [header, ...rows].map((row) => row.map((cell) => controlsCsvField(cell)).join(",")).join("\r\n") + "\r\n";

/** One row per control in scope of each audit (one row for an audit with none concluded yet). */
export function internalAuditsCsv(audits: EvidenceAudit[]): string {
	const header = [
		"audit_id",
		"title",
		"framework",
		"scope",
		"criteria",
		"planned_date",
		"status",
		"lead_auditor_user_id",
		"lead_auditor_name",
		"independence_conflicts",
		"independence_override_reason",
		"started_at",
		"reported_at",
		"summary",
		"control_id",
		"conclusion",
		"note",
		"finding_id",
	];
	const rows: (string | number | null)[][] = [];
	for (const a of audits) {
		const base = [
			a.id,
			a.title,
			a.framework,
			a.scope,
			a.criteria,
			a.plannedDate,
			a.status,
			a.leadAuditorUserId ?? "",
			a.leadAuditorName,
			a.independenceConflicts.join("; "),
			a.independenceOverrideReason,
			a.startedAt ?? "",
			a.reportedAt ?? "",
			a.summary,
		];
		const byControl = new Map(a.conclusions.map((c) => [c.controlId, c]));
		const controls = a.controls.length ? a.controls : [{ controlId: "", title: "" }];
		for (const control of controls) {
			const c = byControl.get(control.controlId);
			rows.push([...base, control.controlId, c?.conclusion ?? "", c?.note ?? "", c?.findingId ?? ""]);
		}
	}
	return csv(header, rows);
}

/** One row per decision or action of each review (one row for a review with none). */
export function managementReviewsCsv(reviews: EvidenceReview[]): string {
	const header = [
		"review_id",
		"title",
		"period_from",
		"period_to",
		"meeting_date",
		"status",
		"attendee_user_ids",
		"external_attendees",
		"held_at",
		"signed_off_at",
		"signed_off_by_user_id",
		"action_id",
		"action_category",
		"action_description",
		"action_owner",
		"action_due_date",
		"action_status",
		"action_finding_id",
	];
	const rows: (string | number | null)[][] = [];
	for (const r of reviews) {
		const base = [
			r.id,
			r.title,
			r.periodFrom,
			r.periodTo,
			r.meetingDate,
			r.status,
			r.attendeeUserIds.join("; "),
			r.externalAttendees.join("; "),
			r.heldAt ?? "",
			r.signedOffAt ?? "",
			r.signedOffByUserId ?? "",
		];
		if (!r.actions.length) rows.push([...base, "", "", "", "", "", "", ""]);
		for (const a of r.actions) rows.push([...base, a.id, a.category, a.description, a.owner, a.dueDate, a.status, a.findingId ?? ""]);
	}
	return csv(header, rows);
}
