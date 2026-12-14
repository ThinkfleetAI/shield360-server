// SHIELD: internal audits and management reviews — the overdue reminders.
//
// Run once a day by the control history job (controls/history/cron), after
// the findings' overdue alert. Two alerts, each raised once through the alert
// channels:
//
//   internal_audit.overdue      an audit still planned after its planned day ended; once per planned date
//   management_review.overdue   the review interval has passed since the last review held (or since the
//                               settings were saved, before any); once per due date
//
// Which date an alert was raised for is stored with a conditional update, so
// of two runs at once only one raises it; a new planned date or a new review
// can raise it again. Alerts carry dates, frameworks and counts, never a
// title or anything else a person typed: alerts go to chat and email.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { nextReviewDue } from "./schedule";
import { MS_LIMITS, auditHref, dayEnded, dayKey, startOfUtcDay } from "./types";

/** Alerts one run raises at most, per kind; the rest wait for the next run. */
export const MAX_REMINDERS_PER_RUN = 200;

export type ReminderDeps = { emit: typeof emitAlertEvent };
const liveDeps: ReminderDeps = { emit: emitAlertEvent };

type Place = { databaseConfig: { projectId: string | null; project: { organisationId: string } | null } | null };
const placeOf = (row: Place & { databaseConfigId: string }) => {
	const organisationId = row.databaseConfig?.project?.organisationId;
	const projectId = row.databaseConfig?.projectId;
	return organisationId && projectId && isValidTenantId(row.databaseConfigId) ? { organisationId, projectId } : null;
};
const PLACE_SELECT = { databaseConfig: { select: { projectId: true, project: { select: { organisationId: true } } } } } as const;
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

async function auditReminders(now: Date, deps: ReminderDeps) {
	const m = getMessage();
	const rows = await prisma.internalAudit.findMany({
		where: { status: "planned", plannedDate: { lt: startOfUtcDay(now) } },
		select: { id: true, databaseConfigId: true, framework: true, controlIds: true, plannedDate: true, overdueAlertedFor: true, ...PLACE_SELECT },
		orderBy: { plannedDate: "asc" },
		take: 5000,
	});
	let alerts = 0;
	let failed = 0;
	// SHIELD: product modules — Compliance's reminders skip organisations without it.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	for (const row of rows) {
		if (alerts >= MAX_REMINDERS_PER_RUN) break;
		if (row.overdueAlertedFor && row.overdueAlertedFor.getTime() === row.plannedDate.getTime()) continue;
		const place = placeOf(row);
		if (!place) continue;
		if (!(await gate.allowsConfig(row.databaseConfigId))) continue;
		try {
			const { count } = await prisma.internalAudit.updateMany({
				where: { id: row.id, status: "planned", plannedDate: row.plannedDate, overdueAlertedFor: row.overdueAlertedFor },
				data: { overdueAlertedFor: row.plannedDate },
			});
			if (count !== 1) continue;
			const planned = dayKey(row.plannedDate);
			const framework = m.CONTROLS_FRAMEWORK_LABELS[row.framework] || row.framework;
			await deps.emit({
				...place,
				databaseConfigId: row.databaseConfigId,
				kind: "internal_audit.overdue",
				severity: "warning",
				title: m.AUDIT_ALERT_OVERDUE_TITLE(framework),
				body: m.AUDIT_ALERT_OVERDUE_BODY(planned),
				link: auditHref(row.id),
				dedupeKey: `internal_audit:overdue:${row.id}:${planned}`,
				attributes: { framework: row.framework, plannedDate: planned, controls: row.controlIds.length },
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`Internal audit overdue alert failed for ${row.id}: ${errorText(err)}`);
		}
	}
	return { overdue: rows.length, alerts, failed };
}

async function reviewReminders(now: Date, deps: ReminderDeps) {
	const m = getMessage();
	// Every environment with a review held or settings saved: the only ones a review can be due in.
	const [held, settings] = await Promise.all([
		prisma.managementReview.groupBy({ by: ["databaseConfigId"], where: { status: { in: ["held", "signed_off"] } }, _max: { meetingDate: true } }),
		prisma.managementSystemSettings.findMany({ select: { databaseConfigId: true, reviewIntervalMonths: true, reviewOverdueAlertedFor: true, createdAt: true } }),
	]);
	const last = new Map(held.map((h) => [h.databaseConfigId, h._max.meetingDate ?? null]));
	const byConfig = new Map(settings.map((s) => [s.databaseConfigId, s]));
	const configs = Array.from(new Set(Array.from(last.keys()).concat(Array.from(byConfig.keys()))));
	let overdue = 0;
	let alerts = 0;
	let failed = 0;
	// SHIELD: product modules — Compliance's reminders skip organisations without it.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	for (const databaseConfigId of configs) {
		if (alerts >= MAX_REMINDERS_PER_RUN) break;
		if (!(await gate.allowsConfig(databaseConfigId))) continue;
		const s = byConfig.get(databaseConfigId) ?? null;
		const due = nextReviewDue({ reviewIntervalMonths: s?.reviewIntervalMonths ?? MS_LIMITS.intervalDefaultMonths, settingsCreatedAt: s?.createdAt ?? null, lastReviewDate: last.get(databaseConfigId) ?? null });
		if (!due || !dayEnded(due, now)) continue;
		overdue += 1;
		const alertedFor = s?.reviewOverdueAlertedFor ?? null;
		if (alertedFor && alertedFor.getTime() === due.getTime()) continue;
		try {
			const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { projectId: true, project: { select: { organisationId: true } } } });
			const place = placeOf({ databaseConfigId, databaseConfig: config });
			if (!place) continue;
			let claimed = false;
			if (s) {
				const { count } = await prisma.managementSystemSettings.updateMany({ where: { databaseConfigId, reviewOverdueAlertedFor: alertedFor }, data: { reviewOverdueAlertedFor: due } });
				claimed = count === 1;
			} else {
				// No settings yet: the first run to create the row raises the alert; another run's create fails on the key.
				claimed = await prisma.managementSystemSettings
					.create({ data: { databaseConfigId, reviewOverdueAlertedFor: due } })
					.then(() => true)
					.catch(() => false);
			}
			if (!claimed) continue;
			const dueDay = dayKey(due);
			await deps.emit({
				...place,
				databaseConfigId,
				kind: "management_review.overdue",
				severity: "warning",
				title: m.REVIEW_ALERT_OVERDUE_TITLE,
				body: m.REVIEW_ALERT_OVERDUE_BODY(dueDay, s?.reviewIntervalMonths ?? MS_LIMITS.intervalDefaultMonths),
				link: "/compliance/management-review",
				dedupeKey: `management_review:overdue:${databaseConfigId}:${dueDay}`,
				attributes: { dueDate: dueDay, intervalMonths: s?.reviewIntervalMonths ?? MS_LIMITS.intervalDefaultMonths },
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`Management review overdue alert failed for ${databaseConfigId}: ${errorText(err)}`);
		}
	}
	return { overdue, alerts, failed };
}

export async function runManagementSystemReminders(now = new Date(), deps: ReminderDeps = liveDeps) {
	const audits = await auditReminders(now, deps);
	const reviews = await reviewReminders(now, deps);
	return { audits, reviews };
}
