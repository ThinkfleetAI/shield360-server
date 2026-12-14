// SHIELD: AI intake over an audit period, for the evidence package. Pure.
//
// A request's status at a moment is the status its last step before that
// moment left it in, so a package for a past period says what was waiting at
// the period's end even if it was decided since. Counted over the period's
// UTC days, both included:
//
//   submitted      submitted during the period
//   approved       approved during the period
//   rejected       rejected during the period
//   withdrawn      withdrawn during the period
//   open at end    submitted by the end and not decided or withdrawn then
//   overdue        open at the end, waiting for a reviewer, and submitted
//                  more than the review target before the end
//
// Listed: every request submitted by the end that was not already final
// before the period began, with its steps up to the end. The requester and
// reviewer are user ids.

import { controlsCsvField } from "@/lib/platform/governance/controls/csv";
import { AWAITING_REVIEW, FINAL_STATUSES, INTAKE_LIMITS, type IntakeDetail, type IntakeStatus } from "./types";

const DAY_MS = 86_400_000;

export type PeriodIntake = IntakeDetail & {
	statusAtEnd: IntakeStatus;
	submittedInPeriod: boolean;
	decidedInPeriod: boolean;
	overdueAtEnd: boolean;
};

export type IntakePeriodSummary = { submitted: number; approved: number; rejected: number; withdrawn: number; openAtEnd: number; overdueAtEnd: number };

export type IntakeForPeriod = { from: string; to: string; summary: IntakePeriodSummary; requests: PeriodIntake[] };

const at = (iso: string) => Date.parse(iso);

/** The status just before `moment` (ms), or null when the request was submitted later. */
export function intakeStatusAt(request: IntakeDetail, moment: number): IntakeStatus | null {
	if (at(request.createdAt) >= moment) return null;
	let status: IntakeStatus | null = null;
	for (const e of [...request.events].sort((a, b) => at(a.at) - at(b.at))) {
		if (at(e.at) >= moment) break;
		status = e.toStatus;
	}
	return status ?? "submitted";
}

export function intakeForPeriod(requests: IntakeDetail[], from: string, to: string): IntakeForPeriod {
	const start = Date.parse(`${from}T00:00:00.000Z`);
	const end = Date.parse(`${to}T00:00:00.000Z`) + DAY_MS;
	const summary: IntakePeriodSummary = { submitted: 0, approved: 0, rejected: 0, withdrawn: 0, openAtEnd: 0, overdueAtEnd: 0 };
	const rows: PeriodIntake[] = [];
	const inPeriod = (iso: string) => at(iso) >= start && at(iso) < end;
	for (const r of requests) {
		const atEnd = intakeStatusAt(r, end);
		if (!atEnd) continue;
		const atStart = intakeStatusAt(r, start);
		if (atStart && FINAL_STATUSES.includes(atStart)) continue;
		const submittedInPeriod = at(r.createdAt) >= start;
		const reached = (status: IntakeStatus) => r.events.some((e) => e.toStatus === status && inPeriod(e.at));
		const open = !FINAL_STATUSES.includes(atEnd);
		const overdueAtEnd = AWAITING_REVIEW.includes(atEnd) && end - at(r.createdAt) > INTAKE_LIMITS.reviewTargetDays * DAY_MS;
		if (submittedInPeriod) summary.submitted += 1;
		if (reached("approved")) summary.approved += 1;
		if (reached("rejected")) summary.rejected += 1;
		if (reached("withdrawn")) summary.withdrawn += 1;
		if (open) summary.openAtEnd += 1;
		if (overdueAtEnd) summary.overdueAtEnd += 1;
		rows.push({
			...r,
			events: r.events.filter((e) => at(e.at) < end),
			statusAtEnd: atEnd,
			submittedInPeriod,
			decidedInPeriod: reached("approved") || reached("rejected"),
			overdueAtEnd,
		});
	}
	rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	return { from, to, summary, requests: rows };
}

/**
 * One row per request, as the period sees it. People type the text columns,
 * so a leading = + - @ is defused as in the controls export.
 */
export function intakeCsv(period: IntakeForPeriod): string {
	const header = [
		"request_id",
		"asset_type",
		"asset_key",
		"name",
		"vendor",
		"requester_user_id",
		"purpose",
		"use_case",
		"data_categories",
		"users",
		"justification",
		"requested_days",
		"status_at_end",
		"status_now",
		"submitted_in_period",
		"decided_in_period",
		"overdue_at_end",
		"risk_rating",
		"owner",
		"conditions",
		"decision_expires_at",
		"rejection_reason",
		"reviewer_user_id",
		"decided_at",
		"effects",
		"risk_id",
		"created_at",
		"steps",
	];
	const yes = (b: boolean) => (b ? "yes" : "no");
	const rows = period.requests.map((r) => [
		r.id,
		r.assetType,
		r.assetKey ?? "",
		r.name,
		r.vendor,
		r.requesterUserId,
		r.purpose,
		r.useCase,
		r.dataCategories.join("; "),
		r.users,
		r.justification,
		r.requestedDays,
		r.statusAtEnd,
		r.status,
		yes(r.submittedInPeriod),
		yes(r.decidedInPeriod),
		yes(r.overdueAtEnd),
		r.riskRating ?? "",
		r.owner,
		r.conditions,
		r.decisionExpiresAt ?? "",
		r.rejectionReason,
		r.reviewerUserId ?? "",
		r.decidedAt ?? "",
		r.effects.map((e) => `${e.kind}:${e.outcome}:${e.code}`).join("; "),
		r.riskId ?? "",
		r.createdAt,
		r.events.map((e) => `${e.at} ${e.action} ${e.fromStatus ?? "-"}>${e.toStatus}${e.actorUserId ? ` by ${e.actorUserId}` : ""}`).join("; "),
	]);
	// BOM, so Excel reads the file as UTF-8 rather than the local code page.
	return "﻿" + [header, ...rows].map((row) => row.map((cell) => controlsCsvField(cell)).join(",")).join("\r\n") + "\r\n";
}
