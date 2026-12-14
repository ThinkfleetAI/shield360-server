// SHIELD: findings — the overdue alert.
//
// Run once a day by the control history job (controls/history/cron). A
// finding whose corrective action is not yet done when its due day has ended
// raises one `finding.overdue` alert through the alert channels. Which due
// date it was raised for is stored (a conditional update, so of two runs at
// once only one raises it); moving the due date can raise it again.
//
// The alert carries the severity, linked controls and due date, never the
// title or any other text a person typed: alerts go to chat and email.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { DUE_STATUSES, findingHref } from "./types";

/** Alerts one run raises at most; the rest wait for the next run. */
export const MAX_OVERDUE_ALERTS_PER_RUN = 200;

export type OverdueDeps = { emit: typeof emitAlertEvent };
const liveDeps: OverdueDeps = { emit: emitAlertEvent };

const startOfUtcDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

export async function runFindingOverdueAlerts(now = new Date(), deps: OverdueDeps = liveDeps): Promise<{ overdue: number; alerts: number; failed: number }> {
	const m = getMessage();
	// Due days before today have ended.
	const today = startOfUtcDay(now);
	const rows = await prisma.complianceFinding.findMany({
		where: { status: { in: [...DUE_STATUSES] }, dueDate: { lt: today } },
		select: {
			id: true,
			databaseConfigId: true,
			severity: true,
			status: true,
			framework: true,
			controlIds: true,
			dueDate: true,
			overdueAlertedFor: true,
			databaseConfig: { select: { projectId: true, project: { select: { organisationId: true } } } },
		},
		orderBy: { dueDate: "asc" },
		take: 5000,
	});
	let alerts = 0;
	let failed = 0;
	// SHIELD: product modules — Compliance's reminders skip organisations without it.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	for (const row of rows) {
		if (alerts >= MAX_OVERDUE_ALERTS_PER_RUN) break;
		if (row.overdueAlertedFor && row.overdueAlertedFor.getTime() === row.dueDate.getTime()) continue;
		const organisationId = row.databaseConfig?.project?.organisationId;
		const projectId = row.databaseConfig?.projectId;
		if (!organisationId || !projectId || !isValidTenantId(row.databaseConfigId)) continue;
		if (!(await gate.allows(organisationId))) continue;
		try {
			const { count } = await prisma.complianceFinding.updateMany({
				where: { id: row.id, overdueAlertedFor: row.overdueAlertedFor, dueDate: row.dueDate, status: { in: [...DUE_STATUSES] } },
				data: { overdueAlertedFor: row.dueDate },
			});
			if (count !== 1) continue;
			const due = row.dueDate.toISOString().slice(0, 10);
			const controls = row.controlIds.slice(0, 5).join(", ");
			const severity = m.FINDING_SEVERITY_LABELS[row.severity] || row.severity;
			await deps.emit({
				organisationId,
				projectId,
				databaseConfigId: row.databaseConfigId,
				kind: "finding.overdue",
				severity: row.severity === "critical" || row.severity === "high" ? "critical" : "warning",
				title: m.FINDING_ALERT_OVERDUE_TITLE(severity, controls),
				body: m.FINDING_ALERT_OVERDUE_BODY(due, m.FINDING_STATUS_LABELS[row.status] || row.status),
				link: findingHref(row.id),
				dedupeKey: `finding:overdue:${row.id}:${due}`,
				attributes: { severity: row.severity, status: row.status, dueDate: due, framework: row.framework, controls: row.controlIds.length },
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`Finding overdue alert failed for ${row.id}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		}
	}
	return { overdue: rows.length, alerts, failed };
}
