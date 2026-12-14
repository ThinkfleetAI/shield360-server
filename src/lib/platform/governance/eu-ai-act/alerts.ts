// SHIELD: EU AI Act Art. 73 — serious incident alerts, through the existing
// alert kinds and channels.
//
//   ai_incident.recorded  a serious incident was recorded: the reporting
//                         deadline, raised at once since the shortest is two days
//   ai_incident.overdue   an incident is open past its deadline with no report
//                         sent; raised once per deadline by the daily job
//
// Alerts go to chat and email, so they carry the category, the deadline and
// its Article paragraph, and the system's name as the inventory found it:
// never the title, summary or anything else a person typed.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { alertSafeName } from "@/lib/platform/governance/inventory/display";
import { reportDay } from "@/lib/platform/governance/report-format";
import { consoleLog } from "@/utils/log";
import { deadlineRule } from "./deadlines";
import { euTabHref, isIncidentCategory, type Incident } from "./types";

export type AlertDeps = { emit: typeof emitAlertEvent };
const liveDeps: AlertDeps = { emit: emitAlertEvent };

/** Alerts one run raises at most; the rest wait for the next run. */
export const MAX_INCIDENT_ALERTS_PER_RUN = 200;

const incidentHref = (id: string) => `${euTabHref("incidents")}&incident=${encodeURIComponent(id)}`;

async function scopeOf(tenantId: string): Promise<{ organisationId: string; projectId: string } | null> {
	if (!isValidTenantId(tenantId)) return null;
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId;
	return organisationId && config?.projectId ? { organisationId, projectId: config.projectId } : null;
}

/** A serious incident was recorded. Never throws. */
export async function alertIncidentRecorded(tenantId: string, incident: Incident, deps: AlertDeps = liveDeps): Promise<void> {
	try {
		const m = getMessage();
		const scope = await scopeOf(tenantId);
		if (!scope) return;
		await deps.emit({
			...scope,
			databaseConfigId: tenantId,
			kind: "ai_incident.recorded",
			severity: incident.deadlineDays <= 2 || incident.category === "death" ? "critical" : "warning",
			title: m.EU_ALERT_INCIDENT_TITLE(m.EU_INCIDENT_CATEGORY_LABELS[incident.category] || incident.category, alertSafeName(incident.assetName)),
			body: m.EU_ALERT_INCIDENT_BODY(reportDay(incident.deadlineAt), incident.deadlineBasis),
			link: incidentHref(incident.id),
			dedupeKey: `ai_incident:recorded:${incident.id}`,
			attributes: { category: incident.category, widespread: incident.widespread, deadline: incident.deadlineAt, basis: incident.deadlineBasis },
		});
	} catch (err) {
		consoleLog(`Serious incident alert failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
}

/**
 * Raises `ai_incident.overdue` for incidents open past their deadline with no
 * report sent, once per deadline (a conditional update, so of two runs at once
 * only one raises it). Run once a day by the control history job.
 */
export async function runIncidentOverdueAlerts(now = new Date(), deps: AlertDeps = liveDeps): Promise<{ overdue: number; alerts: number; failed: number }> {
	const m = getMessage();
	const rows = await prisma.aiSeriousIncident.findMany({
		where: { status: "open", deadlineAt: { lt: now }, initialReportAt: null, reportSentAt: null },
		select: {
			id: true,
			databaseConfigId: true,
			assetName: true,
			category: true,
			widespread: true,
			deadlineAt: true,
			overdueAlertedFor: true,
			databaseConfig: { select: { projectId: true, project: { select: { organisationId: true } } } },
		},
		orderBy: { deadlineAt: "asc" },
		take: 5000,
	});
	let alerts = 0;
	let failed = 0;
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	for (const row of rows) {
		if (alerts >= MAX_INCIDENT_ALERTS_PER_RUN) break;
		if (row.overdueAlertedFor && row.overdueAlertedFor.getTime() === row.deadlineAt.getTime()) continue;
		const organisationId = row.databaseConfig?.project?.organisationId;
		const projectId = row.databaseConfig?.projectId;
		if (!organisationId || !projectId || !isValidTenantId(row.databaseConfigId)) continue;
		if (!(await gate.allows(organisationId))) continue;
		try {
			const { count } = await prisma.aiSeriousIncident.updateMany({
				where: { id: row.id, status: "open", deadlineAt: row.deadlineAt, overdueAlertedFor: row.overdueAlertedFor },
				data: { overdueAlertedFor: row.deadlineAt },
			});
			if (count !== 1) continue;
			const category = isIncidentCategory(row.category) ? row.category : "health";
			const basis = deadlineRule(category, row.widespread).basis;
			await deps.emit({
				organisationId,
				projectId,
				databaseConfigId: row.databaseConfigId,
				kind: "ai_incident.overdue",
				severity: "critical",
				title: m.EU_ALERT_OVERDUE_TITLE(m.EU_INCIDENT_CATEGORY_LABELS[category] || category, alertSafeName(row.assetName)),
				body: m.EU_ALERT_OVERDUE_BODY(reportDay(row.deadlineAt.toISOString()), basis),
				link: incidentHref(row.id),
				dedupeKey: `ai_incident:overdue:${row.id}:${row.deadlineAt.toISOString()}`,
				attributes: { category, deadline: row.deadlineAt.toISOString(), basis },
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`Serious incident overdue alert failed for ${row.id}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		}
	}
	return { overdue: rows.length, alerts, failed };
}
