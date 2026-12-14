// SHIELD: findings over an audit period, for the evidence package. Pure.
//
// A finding's status at a moment is the status its last step before that
// moment left it in (the steps are kept with when they were taken), so a
// package for a past period says what was open at the period's end even if
// it has closed since. Counted over the period's UTC days, both included:
//
//   opened        raised during the period
//   closed        closed during the period
//   open at end   raised by the end and neither closed nor accepted then
//   accepted      accepted as a risk at the end
//   overdue       open at the end, its action not yet done, and its due day before the last day
//
// Listed: every finding raised by the end that was not already closed before
// the period began, with its steps up to the end.

import { controlsCsvField } from "@/lib/platform/governance/controls/csv";
import { DUE_STATUSES, type FindingEvent, type FindingStatus, type FindingView } from "./types";

const DAY_MS = 86_400_000;

export type FindingWithEvents = FindingView & { events: FindingEvent[] };

export type PeriodFinding = FindingWithEvents & {
	/** The status at the end of the period. */
	statusAtEnd: FindingStatus;
	openedInPeriod: boolean;
	closedInPeriod: boolean;
	overdueAtEnd: boolean;
};

export type FindingsPeriodSummary = { opened: number; closed: number; openAtEnd: number; acceptedAtEnd: number; overdueAtEnd: number };

export type FindingsForPeriod = { from: string; to: string; summary: FindingsPeriodSummary; findings: PeriodFinding[] };

const at = (iso: string) => Date.parse(iso);

/** The status the finding was in just before `moment` (ms), or null when it was raised later. */
export function statusAt(finding: FindingWithEvents, moment: number): FindingStatus | null {
	if (at(finding.createdAt) >= moment) return null;
	let status: FindingStatus | null = null;
	for (const e of [...finding.events].sort((a, b) => at(a.at) - at(b.at))) {
		if (at(e.at) >= moment) break;
		status = e.toStatus;
	}
	// Steps are written with the finding; one missing still leaves it raised.
	return status ?? "open";
}

export function findingsForPeriod(findings: FindingWithEvents[], from: string, to: string): FindingsForPeriod {
	const start = Date.parse(`${from}T00:00:00.000Z`);
	const end = Date.parse(`${to}T00:00:00.000Z`) + DAY_MS;
	const summary: FindingsPeriodSummary = { opened: 0, closed: 0, openAtEnd: 0, acceptedAtEnd: 0, overdueAtEnd: 0 };
	const rows: PeriodFinding[] = [];
	for (const f of findings) {
		const atEnd = statusAt(f, end);
		if (!atEnd) continue;
		if (statusAt(f, start) === "closed") continue;
		const openedInPeriod = at(f.createdAt) >= start;
		const closedInPeriod = f.events.some((e) => e.toStatus === "closed" && at(e.at) >= start && at(e.at) < end);
		const live = atEnd !== "closed" && atEnd !== "accepted";
		const overdueAtEnd = live && DUE_STATUSES.includes(atEnd) && f.dueDate < to;
		if (openedInPeriod) summary.opened += 1;
		if (closedInPeriod) summary.closed += 1;
		if (live) summary.openAtEnd += 1;
		if (atEnd === "accepted") summary.acceptedAtEnd += 1;
		if (overdueAtEnd) summary.overdueAtEnd += 1;
		rows.push({ ...f, events: f.events.filter((e) => at(e.at) < end), statusAtEnd: atEnd, openedInPeriod, closedInPeriod, overdueAtEnd });
	}
	rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	return { from, to, summary, findings: rows };
}

/**
 * One row per finding, as the period sees it. People type the text columns,
 * so a leading = + - @ is defused as in the controls export.
 */
export function findingsCsv(period: FindingsForPeriod): string {
	const header = [
		"finding_id",
		"source",
		"framework",
		"controls",
		"risk_id",
		"title",
		"description",
		"severity",
		"owner",
		"due_date",
		"status_at_end",
		"status_now",
		"opened_in_period",
		"closed_in_period",
		"overdue_at_end",
		"containment",
		"root_cause",
		"action_plan",
		"action_done_at",
		"effectiveness_review_at",
		"effectiveness_basis",
		"effectiveness_reason",
		"acceptance_justification",
		"acceptance_approver",
		"created_at",
		"closed_at",
		"steps",
	];
	const yes = (b: boolean) => (b ? "yes" : "no");
	const rows = period.findings.map((f) => [
		f.id,
		f.source,
		f.framework,
		f.controlIds.join("; "),
		f.riskId ?? "",
		f.title,
		f.description,
		f.severity,
		f.owner,
		f.dueDate,
		f.statusAtEnd,
		f.status,
		yes(f.openedInPeriod),
		yes(f.closedInPeriod),
		yes(f.overdueAtEnd),
		f.containment,
		f.rootCause,
		f.actionPlan,
		f.actionDoneAt ?? "",
		f.effectivenessReviewAt ?? "",
		f.effectivenessBasis ?? "",
		f.effectivenessReason,
		f.acceptanceJustification,
		f.acceptanceApprover,
		f.createdAt,
		f.closedAt ?? "",
		f.events.map((e) => `${e.at} ${e.action} ${e.fromStatus ?? "-"}>${e.toStatus}${e.actorUserId ? ` by ${e.actorUserId}` : ""}`).join("; "),
	]);
	// BOM, so Excel reads the file as UTF-8 rather than the local code page.
	return "﻿" + [header, ...rows].map((row) => row.map((cell) => controlsCsvField(cell)).join(",")).join("\r\n") + "\r\n";
}
