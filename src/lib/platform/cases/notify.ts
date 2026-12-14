// SHIELD: security cases — telling the alert channels.
//
// A case being assigned, escalated, or passing its SLA due date raises an
// alert through emitAlertEvent, so it reaches Slack, Teams, email, webhooks or
// PagerDuty wherever an enabled event rule routes the kind. An alert carries
// the case's severity, status and due date and a link to it — never its title,
// description, comments, the assignee's name or who it is about: alerts go to
// chat and email, and those are free text that may name a person.

import getMessage from "@/constants/messages";
import { emitAlertEvent, type AlertEventInput } from "@/lib/alerts/emit";
import { consoleLog } from "@/utils/log";
import { caseHref, type CaseSeverity, type CaseStatus } from "./types";

export const CASE_ALERT_KINDS = {
	assigned: "case.assigned",
	escalated: "case.escalated",
	slaBreached: "case.sla_breached",
} as const;

export type CaseNotice = {
	organisationId: string;
	projectId?: string;
	databaseConfigId: string;
	caseId: string;
	severity: CaseSeverity;
	status: CaseStatus;
	slaDueAt: Date;
};

export type Emit = (input: AlertEventInput) => Promise<unknown>;

const alertSeverity = (severity: CaseSeverity): AlertEventInput["severity"] => (severity === "critical" || severity === "high" ? "critical" : severity === "medium" ? "warning" : "info");

function base(n: CaseNotice) {
	return {
		organisationId: n.organisationId,
		...(n.projectId ? { projectId: n.projectId } : {}),
		databaseConfigId: n.databaseConfigId,
		link: caseHref(n.caseId),
		attributes: { caseId: n.caseId, severity: n.severity, status: n.status, slaDueAt: n.slaDueAt.toISOString() },
	};
}

/** A case was given to someone. One alert per assignment. */
export async function notifyAssigned(n: CaseNotice, assignment: string, emit: Emit = emitAlertEvent): Promise<void> {
	const m = getMessage();
	await safe(() =>
		emit({
			...base(n),
			kind: CASE_ALERT_KINDS.assigned,
			severity: alertSeverity(n.severity) === "critical" ? "warning" : "info",
			title: m.CASE_ALERT_ASSIGNED_TITLE(m.CASE_SEVERITY_LABELS[n.severity]),
			body: m.CASE_ALERT_ASSIGNED_BODY(n.slaDueAt.toISOString().slice(0, 16).replace("T", " ")),
			dedupeKey: `case:assigned:${n.caseId}:${assignment}`,
		})
	);
}

/** A case was escalated, with or without a corrective-action finding. */
export async function notifyEscalated(n: CaseNotice, findingRaised: boolean, emit: Emit = emitAlertEvent): Promise<void> {
	const m = getMessage();
	await safe(() =>
		emit({
			...base(n),
			kind: CASE_ALERT_KINDS.escalated,
			severity: alertSeverity(n.severity),
			title: m.CASE_ALERT_ESCALATED_TITLE(m.CASE_SEVERITY_LABELS[n.severity]),
			body: findingRaised ? m.CASE_ALERT_ESCALATED_BODY_FINDING : m.CASE_ALERT_ESCALATED_BODY,
			dedupeKey: `case:escalated:${n.caseId}:${Date.now()}`,
			attributes: { ...base(n).attributes, findingRaised },
		})
	);
}

/** A case passed its SLA due date while still open. Once per due date. */
export async function notifySlaBreached(n: CaseNotice, emit: Emit = emitAlertEvent): Promise<void> {
	const m = getMessage();
	const due = n.slaDueAt.toISOString();
	await emit({
		...base(n),
		kind: CASE_ALERT_KINDS.slaBreached,
		severity: alertSeverity(n.severity),
		title: m.CASE_ALERT_SLA_TITLE(m.CASE_SEVERITY_LABELS[n.severity]),
		body: m.CASE_ALERT_SLA_BODY(due.slice(0, 16).replace("T", " "), m.CASE_STATUS_LABELS[n.status] || n.status),
		dedupeKey: `case:sla:${n.caseId}:${due}`,
	});
}

async function safe(send: () => Promise<unknown>) {
	try {
		await send();
	} catch (err) {
		consoleLog(`Case notification failed: ${err instanceof Error ? err.name : "error"}`);
	}
}
