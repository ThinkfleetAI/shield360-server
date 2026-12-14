// SHIELD: AI system impact assessments — the overdue reassessment alert.
//
// Run once a day by the control history job (controls/history/cron). An
// approved assessment whose next review day has ended raises one
// `impact_assessment.overdue` alert through the alert channels. Which review
// date it was raised for is stored (a conditional update, so of two runs at
// once only one raises it); approving a new version sets a new date and can
// raise it again.
//
// The alert carries the asset's type and name (as the inventory found it:
// a service or agent name, not text a person typed), the version and the
// review date, never any text a person typed: alerts go to chat and email.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { alertSafeName } from "@/lib/platform/governance/inventory/display";
import { reportDay } from "@/lib/platform/governance/report-format";
import { assessmentHref } from "./types";

/** Alerts one run raises at most; the rest wait for the next run. */
export const MAX_OVERDUE_ALERTS_PER_RUN = 200;

export type OverdueDeps = { emit: typeof emitAlertEvent };
const liveDeps: OverdueDeps = { emit: emitAlertEvent };

const startOfUtcDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

export async function runImpactAssessmentOverdueAlerts(now = new Date(), deps: OverdueDeps = liveDeps): Promise<{ overdue: number; alerts: number; failed: number }> {
	const m = getMessage();
	const today = startOfUtcDay(now);
	const rows = await prisma.impactAssessment.findMany({
		where: { status: "approved", nextReviewDate: { lt: today } },
		select: {
			id: true,
			databaseConfigId: true,
			assetType: true,
			assetName: true,
			version: true,
			nextReviewDate: true,
			overdueAlertedFor: true,
			databaseConfig: { select: { projectId: true, project: { select: { organisationId: true } } } },
		},
		orderBy: { nextReviewDate: "asc" },
		take: 5000,
	});
	let alerts = 0;
	let failed = 0;
	// SHIELD: product modules — Compliance's reminders skip organisations without it.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	for (const row of rows) {
		if (alerts >= MAX_OVERDUE_ALERTS_PER_RUN) break;
		if (!row.nextReviewDate) continue;
		if (row.overdueAlertedFor && row.overdueAlertedFor.getTime() === row.nextReviewDate.getTime()) continue;
		const organisationId = row.databaseConfig?.project?.organisationId;
		const projectId = row.databaseConfig?.projectId;
		if (!organisationId || !projectId || !isValidTenantId(row.databaseConfigId)) continue;
		if (!(await gate.allows(organisationId))) continue;
		try {
			const { count } = await prisma.impactAssessment.updateMany({
				where: { id: row.id, status: "approved", nextReviewDate: row.nextReviewDate, overdueAlertedFor: row.overdueAlertedFor },
				data: { overdueAlertedFor: row.nextReviewDate },
			});
			if (count !== 1) continue;
			const due = row.nextReviewDate.toISOString().slice(0, 10);
			const type = m.INVENTORY_TYPE_LABELS[row.assetType] || m.IMPACT_ASSET_FALLBACK;
			await deps.emit({
				organisationId,
				projectId,
				databaseConfigId: row.databaseConfigId,
				kind: "impact_assessment.overdue",
				severity: "warning",
				// SHIELD: the system's name as the inventory found it (a service or agent name, not typed text).
				title: m.IMPACT_ALERT_OVERDUE_TITLE(type, alertSafeName(row.assetName)),
				body: m.IMPACT_ALERT_OVERDUE_BODY(row.version, reportDay(due)),
				link: assessmentHref(row.id),
				dedupeKey: `impact:overdue:${row.id}:${due}`,
				attributes: { assetType: row.assetType, version: row.version, nextReviewDate: due },
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`Impact assessment overdue alert failed for ${row.id}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		}
	}
	return { overdue: rows.length, alerts, failed };
}
