// SHIELD: NAIC AIS Program — the review reminder. Run once a day by the
// control history job (controls/history/cron), after the other governance
// reminders.
//
//   ais_program.review_overdue   an adopted program document passed its next review day; once per that day
//
// Which day the alert was raised for is stored with a conditional update, so
// of two runs at once only one raises it; recording a review sets a new day
// and can raise it again. The alert names the document's kind and dates,
// never its title or anything else a person typed: alerts go to chat and email.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { consoleLog } from "@/utils/log";
import { AIS_PAGE_HREF, dayKey, startOfUtcDay } from "./types";

export const MAX_AIS_REMINDERS_PER_RUN = 200;

export type AisReminderDeps = { emit: typeof emitAlertEvent };
const liveDeps: AisReminderDeps = { emit: emitAlertEvent };

export async function runAisProgramReminders(now = new Date(), deps: AisReminderDeps = liveDeps) {
	const m = getMessage();
	const rows = await prisma.aisProgramDocument.findMany({
		where: { status: "adopted", nextReviewOn: { lt: startOfUtcDay(now) } },
		select: { id: true, organisationId: true, kind: true, nextReviewOn: true, reviewAlertedFor: true, reviewFrequencyMonths: true },
		orderBy: { nextReviewOn: "asc" },
		take: 5000,
	});
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	let alerts = 0;
	let failed = 0;
	for (const row of rows) {
		if (alerts >= MAX_AIS_REMINDERS_PER_RUN) break;
		if (!row.nextReviewOn) continue;
		if (row.reviewAlertedFor && row.reviewAlertedFor.getTime() === row.nextReviewOn.getTime()) continue;
		if (!(await gate.allows(row.organisationId))) continue;
		try {
			const { count } = await prisma.aisProgramDocument.updateMany({
				where: { id: row.id, status: "adopted", nextReviewOn: row.nextReviewOn, reviewAlertedFor: row.reviewAlertedFor },
				data: { reviewAlertedFor: row.nextReviewOn },
			});
			if (count !== 1) continue;
			const due = dayKey(row.nextReviewOn) ?? "";
			const kind = m.AIS_DOCUMENT_KIND_LABELS[row.kind] ?? row.kind;
			await deps.emit({
				organisationId: row.organisationId,
				kind: "ais_program.review_overdue",
				severity: "warning",
				title: m.AIS_ALERT_REVIEW_TITLE(kind),
				body: m.AIS_ALERT_REVIEW_BODY(kind, due, row.reviewFrequencyMonths),
				link: `${AIS_PAGE_HREF}?tab=program`,
				dedupeKey: `ais_program:review:${row.id}:${due}`,
				attributes: { documentKind: row.kind, dueDate: due, reviewFrequencyMonths: row.reviewFrequencyMonths },
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`AIS program review reminder failed for ${row.id}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		}
	}
	return { overdue: rows.length, alerts, failed };
}
