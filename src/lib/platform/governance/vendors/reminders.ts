// SHIELD: third-party vendor oversight — the reminders.
//
// Run once a day by the control history job (controls/history/cron). Two
// alerts, each raised once through the alert channels:
//
//   vendor.review_overdue      an active vendor's next review day has ended; once per review date
//   vendor.evidence_expiring   an active vendor's assurance report, insurance, questionnaire or
//                              contract lapses within REMIND_DAYS (or has lapsed); once per lapse date
//
// Which date an alert was raised for is stored with a conditional update, so
// of two runs at once only one raises it; a new review or new evidence can
// raise it again. Alerts carry the vendor's name only when it is plain (see
// alertSafeName), the item and the date; never anything else a person typed:
// alerts go to chat and email.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { alertSafeName } from "@/lib/platform/governance/inventory/display";
import { consoleLog } from "@/utils/log";
import { reportExpiry } from "./assess";
import { addDays, addMonths, dayOf, type AssuranceReport } from "./types";

/** Alerts one run raises at most, per kind; the rest wait for the next run. */
export const MAX_REMINDERS_PER_RUN = 200;
/** How far ahead a lapse is reminded of. */
export const REMIND_DAYS = 30;
/** How old a questionnaire may be before it is reminded of, when the standard is not read here. */
const QUESTIONNAIRE_MONTHS = 12;

export const VENDORS_HREF = "/compliance/vendors";
export const vendorHref = (id: string) => `${VENDORS_HREF}?vendor=${encodeURIComponent(id)}`;

export type ReminderDeps = { emit: typeof emitAlertEvent };
const liveDeps: ReminderDeps = { emit: emitAlertEvent };

export type ExpiryItem = "assurance_report" | "insurance" | "questionnaire" | "contract";

type Lapses = {
	assuranceReports: unknown;
	insuranceExpiresAt: Date | null;
	questionnaireDate: Date | null;
	contractEnd: Date | null;
	autoRenews: boolean;
};

/** The earliest lapse among a vendor's dated evidence, and what lapses then. */
export function earliestLapse(v: Lapses): { item: ExpiryItem; day: string } | null {
	const candidates: { item: ExpiryItem; day: string }[] = [];
	const reports = Array.isArray(v.assuranceReports) ? (v.assuranceReports as AssuranceReport[]) : [];
	const latestReport = reports.map(reportExpiry).filter((d): d is string => !!d).sort().pop();
	if (latestReport) candidates.push({ item: "assurance_report", day: latestReport });
	if (v.insuranceExpiresAt) candidates.push({ item: "insurance", day: dayOf(v.insuranceExpiresAt) });
	if (v.questionnaireDate) candidates.push({ item: "questionnaire", day: addMonths(dayOf(v.questionnaireDate), QUESTIONNAIRE_MONTHS) });
	if (v.contractEnd && !v.autoRenews) candidates.push({ item: "contract", day: dayOf(v.contractEnd) });
	return candidates.sort((a, b) => a.day.localeCompare(b.day))[0] ?? null;
}

const PLACE = { databaseConfig: { select: { projectId: true, project: { select: { organisationId: true } } } } } as const;
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);
const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

export async function runVendorReminders(now = new Date(), deps: ReminderDeps = liveDeps) {
	const m = getMessage();
	const today = dayOf(now);
	const horizon = addDays(today, REMIND_DAYS);
	const rows = await prisma.aiVendor.findMany({
		where: { status: "active" },
		select: {
			id: true,
			databaseConfigId: true,
			name: true,
			nextReviewAt: true,
			reviewAlertedFor: true,
			expiryAlertedFor: true,
			assuranceReports: true,
			insuranceExpiresAt: true,
			questionnaireDate: true,
			contractEnd: true,
			autoRenews: true,
			...PLACE,
		},
		orderBy: { updatedAt: "asc" },
		take: 5000,
	});
	const out = { reviews: { overdue: 0, alerts: 0 }, expiring: { due: 0, alerts: 0 }, failed: 0 };
	// SHIELD: product modules — Compliance's reminders skip organisations without it.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	for (const row of rows) {
		const organisationId = row.databaseConfig?.project?.organisationId;
		const projectId = row.databaseConfig?.projectId;
		if (!organisationId || !projectId || !isValidTenantId(row.databaseConfigId)) continue;
		const reviewDue = row.nextReviewAt && dayOf(row.nextReviewAt) < today ? dayOf(row.nextReviewAt) : null;
		const lapse = earliestLapse(row);
		const lapseDue = lapse && lapse.day <= horizon ? lapse : null;
		if (reviewDue) out.reviews.overdue += 1;
		if (lapseDue) out.expiring.due += 1;
		const reviewWanted = reviewDue && (!row.reviewAlertedFor || dayOf(row.reviewAlertedFor) !== reviewDue) && out.reviews.alerts < MAX_REMINDERS_PER_RUN;
		const lapseWanted = lapseDue && (!row.expiryAlertedFor || dayOf(row.expiryAlertedFor) !== lapseDue.day) && out.expiring.alerts < MAX_REMINDERS_PER_RUN;
		if (!reviewWanted && !lapseWanted) continue;
		if (!(await gate.allows(organisationId))) continue;
		const name = alertSafeName(row.name) || m.VENDORS_ALERT_UNNAMED;
		const place = { organisationId, projectId, databaseConfigId: row.databaseConfigId };
		try {
			if (reviewWanted && reviewDue) {
				const { count } = await prisma.aiVendor.updateMany({
					where: { id: row.id, nextReviewAt: row.nextReviewAt, reviewAlertedFor: row.reviewAlertedFor },
					data: { reviewAlertedFor: asDate(reviewDue) },
				});
				if (count === 1) {
					await deps.emit({
						...place,
						kind: "vendor.review_overdue",
						severity: "warning",
						title: m.VENDORS_ALERT_REVIEW_TITLE(name),
						body: m.VENDORS_ALERT_REVIEW_BODY(reviewDue),
						link: vendorHref(row.id),
						dedupeKey: `vendor:review:${row.id}:${reviewDue}`,
						attributes: { nextReviewAt: reviewDue },
					});
					out.reviews.alerts += 1;
				}
			}
			if (lapseWanted && lapseDue) {
				const { count } = await prisma.aiVendor.updateMany({
					where: { id: row.id, expiryAlertedFor: row.expiryAlertedFor },
					data: { expiryAlertedFor: asDate(lapseDue.day) },
				});
				if (count === 1) {
					const lapsed = lapseDue.day < today;
					await deps.emit({
						...place,
						kind: "vendor.evidence_expiring",
						severity: lapsed ? "warning" : "info",
						title: m.VENDORS_ALERT_EXPIRY_TITLE(name, m.VENDORS_EXPIRY_ITEM_LABELS[lapseDue.item]),
						body: lapsed ? m.VENDORS_ALERT_EXPIRED_BODY(lapseDue.day) : m.VENDORS_ALERT_EXPIRING_BODY(lapseDue.day),
						link: vendorHref(row.id),
						dedupeKey: `vendor:expiry:${row.id}:${lapseDue.item}:${lapseDue.day}`,
						attributes: { item: lapseDue.item, expiresAt: lapseDue.day },
					});
					out.expiring.alerts += 1;
				}
			}
		} catch (err) {
			out.failed += 1;
			consoleLog(`Vendor reminder failed for ${row.id}: ${errorText(err)}`);
		}
	}
	return out;
}
