// SHIELD: security cases — the SLA breach alert.
//
// Run with the detection scan (every five minutes). A case still open past
// its SLA due date raises one `case.sla_breached` alert through the alert
// channels. When it was raised is stored by a conditional update, so of two
// runs at once only one raises it; reopening a case or moving its due date
// clears it, so the new due date can breach again.

import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { consoleLog } from "@/utils/log";
import { notifySlaBreached, type Emit } from "./notify";
import { isCaseSeverity, isCaseStatus } from "./types";

/** Alerts one run raises at most; the rest wait for the next run. */
export const MAX_SLA_ALERTS_PER_RUN = 200;

export async function runCaseSlaAlerts(now = new Date(), emit: Emit = emitAlertEvent): Promise<{ breached: number; alerts: number; failed: number }> {
	const rows = await prisma.securityCase.findMany({
		where: { status: { in: ["new", "investigating", "escalated"] }, slaDueAt: { lt: now }, slaBreachAlertedAt: null },
		select: {
			id: true,
			databaseConfigId: true,
			severity: true,
			status: true,
			slaDueAt: true,
			databaseConfig: { select: { projectId: true, project: { select: { organisationId: true } } } },
		},
		orderBy: { slaDueAt: "asc" },
		take: MAX_SLA_ALERTS_PER_RUN,
	});
	let alerts = 0;
	let failed = 0;
	// SHIELD: product modules — cases are Security's; organisations without it are skipped.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const row of rows) {
		const organisationId = row.databaseConfig?.project?.organisationId;
		if (!organisationId || !isCaseSeverity(row.severity) || !isCaseStatus(row.status)) continue;
		if (!(await gate.allows(organisationId))) continue;
		try {
			const { count } = await prisma.securityCase.updateMany({
				where: { id: row.id, slaBreachAlertedAt: null, slaDueAt: row.slaDueAt, status: row.status },
				data: { slaBreachAlertedAt: now },
			});
			if (count !== 1) continue;
			await prisma.securityCaseEvent.create({
				data: { caseId: row.id, databaseConfigId: row.databaseConfigId, action: "sla_breach", fromStatus: row.status, toStatus: row.status, changed: [], actorUserId: null },
			});
			await notifySlaBreached(
				{ organisationId, projectId: row.databaseConfig?.projectId ?? undefined, databaseConfigId: row.databaseConfigId, caseId: row.id, severity: row.severity, status: row.status, slaDueAt: row.slaDueAt },
				emit
			);
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`Case SLA alert failed for ${row.id}: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	return { breached: rows.length, alerts, failed };
}
