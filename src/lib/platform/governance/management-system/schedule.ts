// SHIELD: internal audits and management reviews — when things fall due.
// Pure.
//
// The audit programme (clause 9.2.2): audits planned per year, and for each
// control of a framework when an audit last reached a conclusion on it
// (anything but "not audited", in an audit that was reported). A control not
// audited within the audit frequency is due.
//
// Management reviews (clause 9.3.1) fall due the review interval after the
// last one held; before any review is held, the interval after the settings
// were first saved. Without either, nothing is due yet.

import type { PolicyPack } from "@/lib/platform/governance/policy-packs";
import { wasAudited } from "./audit-workflow";
import { MS_LIMITS, addMonths, dayEnded, dayKey, type AuditProgramme, type AuditStatus, type Conclusion } from "./types";

export type ProgrammeAudit = {
	framework: string;
	plannedDate: string;
	status: AuditStatus;
	reportedAt: string | null;
	conclusions: { controlId: string; conclusion: Conclusion }[];
};

/**
 * `notApplicable`: the controls the Statement of Applicability excludes. They
 * are never due: an audit records them as "not audited", so counting them due
 * would keep the programme behind for controls that need no audit.
 */
export function buildProgramme(pack: PolicyPack, audits: ProgrammeAudit[], frequencyMonths: number, now: Date, notApplicable: ReadonlySet<string> = new Set()): AuditProgramme {
	const years = new Map<number, { planned: number; reported: number }>();
	for (const a of audits) {
		const year = Number(a.plannedDate.slice(0, 4));
		const row = years.get(year) ?? { planned: 0, reported: 0 };
		row.planned += 1;
		if (a.status === "reported") row.reported += 1;
		years.set(year, row);
	}
	const last = new Map<string, { at: string; conclusion: Conclusion }>();
	for (const a of audits) {
		if (a.framework !== pack.framework || a.status !== "reported" || !a.reportedAt) continue;
		for (const c of a.conclusions) {
			if (!wasAudited(c.conclusion)) continue;
			const seen = last.get(c.controlId);
			if (!seen || seen.at < a.reportedAt) last.set(c.controlId, { at: a.reportedAt, conclusion: c.conclusion });
		}
	}
	const cutoff = addMonths(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())), -frequencyMonths).toISOString();
	const controls = pack.controls.map((c) => {
		const seen = last.get(c.control_id);
		const excluded = notApplicable.has(c.control_id);
		return {
			controlId: c.control_id,
			title: c.title,
			lastAudited: seen?.at ?? null,
			lastConclusion: seen?.conclusion ?? null,
			due: !excluded && (!seen || seen.at < cutoff),
			notApplicable: excluded,
		};
	});
	return {
		framework: pack.framework,
		frequencyMonths,
		years: Array.from(years.entries())
			.sort(([a], [b]) => a - b)
			.map(([year, v]) => ({ year, ...v })),
		controls,
		due: controls.filter((c) => c.due).length,
	};
}

export type ScheduleInput = {
	reviewIntervalMonths: number;
	/** When the settings were first saved; null when they never were. */
	settingsCreatedAt: Date | null;
	/** The meeting date of the last review held or signed off. */
	lastReviewDate: Date | null;
};

/** When the next review falls due (a UTC day), or null when nothing is due yet. */
export function nextReviewDue(input: ScheduleInput): Date | null {
	const base = input.lastReviewDate ?? input.settingsCreatedAt;
	if (!base) return null;
	const months = Math.min(Math.max(input.reviewIntervalMonths || MS_LIMITS.intervalDefaultMonths, MS_LIMITS.intervalMinMonths), MS_LIMITS.intervalMaxMonths);
	return addMonths(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate())), months);
}

export function reviewSchedule(input: ScheduleInput, now: Date) {
	const due = nextReviewDue(input);
	return {
		reviewIntervalMonths: input.reviewIntervalMonths,
		lastReviewDate: input.lastReviewDate ? dayKey(input.lastReviewDate) : null,
		nextReviewDue: due ? dayKey(due) : null,
		reviewOverdue: !!due && dayEnded(due, now),
	};
}
