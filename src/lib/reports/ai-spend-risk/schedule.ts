import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emailSetup, getEmailTransport } from "@/lib/alerts/email/transport";
import { appUrl, escapeHtml, plain } from "@/lib/mail/invitations";
import { recordAuditEvent } from "@/lib/audit/route";
import { isFixedAccessRole } from "@/lib/rbac/catalog";
import { isValidTimeZone } from "@/lib/timezone";
import { consoleLog } from "@/utils/log";
import { gatherAiSpendRiskData, type ReportTarget } from "./gather";
import { buildAiSpendRiskModel, moneyIn } from "./model";
import { dueMonthKey, monthPeriod } from "./period";
import { renderAiSpendRiskHtml, renderAiSpendRiskPdf, reportFileName } from "./render";

// SHIELD: the AI spend & risk report's monthly email.
//
// One schedule per environment. An administrator turns it on and picks
// recipients from the organisation's members; both are checked again at every
// send, so somebody who has left the organisation since stops receiving it.
// Fixed-access members (an Auditor, a monitoring provider's staff) cannot be
// recipients: their roles download nothing.
//
// The hourly job sends each environment's report for the month just ended,
// once that month is SEND_DELAY_HOURS old in the organisation's zone. Each
// schedule is claimed with a lease before it is built, and the month is
// recorded once sent, so two ticks or two workers never send the same month
// twice. A failure is retried on the next tick, at most MAX_ATTEMPTS times a
// month. The emailed report always pseudonymises people.

export const MAX_RECIPIENTS = 20;
export const MAX_ATTEMPTS = 3;
export const REPORTS_PER_TICK = 10;
export const SEND_LEASE_MS = 15 * 60_000;
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export class ScheduleError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

export type ScheduleView = {
	enabled: boolean;
	recipients: string[];
	lastPeriod: string | null;
	lastSentAt: string | null;
	lastError: string | null;
	/** The month the next email will cover. */
	nextPeriod: string;
	emailAvailable: boolean;
	canManage: boolean;
	/** The members a recipient may be chosen from; only for someone who may change the schedule. */
	members: { email: string; name: string }[] | null;
};

async function organisationZone(organisationId: string): Promise<string> {
	const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { timezone: true } });
	return isValidTimeZone(org?.timezone) ? org!.timezone! : "UTC";
}

/** Members who may receive the report, by lower-cased email. */
export async function eligibleMembers(organisationId: string, now = new Date()): Promise<Map<string, { email: string; name: string }>> {
	const rows = await prisma.organisationUser.findMany({
		where: { organisationId },
		select: { role: true, accessExpiresAt: true, user: { select: { email: true, name: true } } },
	});
	const out = new Map<string, { email: string; name: string }>();
	for (const row of rows) {
		if (isFixedAccessRole(row.role) || (row.accessExpiresAt && row.accessExpiresAt.getTime() <= now.getTime())) continue;
		const email = String(row.user?.email || "").trim();
		if (!email || !EMAIL.test(email)) continue;
		out.set(email.toLowerCase(), { email, name: row.user?.name || "" });
	}
	return out;
}

export async function readSchedule(target: ReportTarget, canManage: boolean, now = new Date()): Promise<ScheduleView> {
	const [row, zone] = await Promise.all([
		prisma.aiSpendRiskReportSchedule.findUnique({ where: { databaseConfigId: target.databaseConfigId } }),
		organisationZone(target.organisationId),
	]);
	const members = canManage ? Array.from((await eligibleMembers(target.organisationId, now)).values()).sort((a, b) => a.email.localeCompare(b.email)) : null;
	return {
		enabled: !!row?.enabled,
		recipients: row?.recipients ?? [],
		lastPeriod: row?.lastPeriod ?? null,
		lastSentAt: row?.lastSentAt?.toISOString() ?? null,
		lastError: row?.lastError ?? null,
		nextPeriod: nextPeriodKey(row?.lastPeriod ?? null, now, zone),
		emailAvailable: emailSetup().available,
		canManage,
		members,
	};
}

/** The month after "YYYY-MM". */
export function monthAfter(key: string): string {
	const [y, m] = key.split("-").map(Number);
	return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** The month the next email covers: the one due now, or the one after the last sent. */
function nextPeriodKey(lastPeriod: string | null, now: Date, zone: string): string {
	const due = dueMonthKey(now, zone);
	return !lastPeriod || lastPeriod < due ? due : monthAfter(lastPeriod);
}

/** `{ enabled, recipients }`, validated: a boolean and up to MAX_RECIPIENTS member emails. */
export function parseScheduleBody(body: unknown): { enabled: boolean; recipients: string[] } {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new ScheduleError(m.MALFORMED_INPUTS);
	const b = body as Record<string, unknown>;
	if (typeof b.enabled !== "boolean") throw new ScheduleError(m.AI_SPEND_RISK_SCHEDULE_INVALID);
	if (!Array.isArray(b.recipients) || b.recipients.some((r) => typeof r !== "string")) throw new ScheduleError(m.AI_SPEND_RISK_SCHEDULE_INVALID);
	const recipients = Array.from(new Set((b.recipients as string[]).map((r) => r.trim()).filter(Boolean)));
	if (recipients.length > MAX_RECIPIENTS) throw new ScheduleError(m.AI_SPEND_RISK_TOO_MANY_RECIPIENTS(MAX_RECIPIENTS));
	if (recipients.some((r) => r.length > 320 || !EMAIL.test(r))) throw new ScheduleError(m.AI_SPEND_RISK_RECIPIENT_INVALID);
	if (b.enabled && !recipients.length) throw new ScheduleError(m.AI_SPEND_RISK_NO_RECIPIENTS);
	return { enabled: b.enabled, recipients };
}

/** Saves the schedule. Recipients must be members; turning it on starts with the month in progress. */
export async function saveSchedule(target: ReportTarget, userId: string, body: unknown, now = new Date()): Promise<ScheduleView> {
	const m = getMessage();
	const input = parseScheduleBody(body);
	const members = await eligibleMembers(target.organisationId, now);
	if (input.recipients.some((r) => !members.has(r.toLowerCase()))) throw new ScheduleError(m.AI_SPEND_RISK_RECIPIENT_NOT_MEMBER);
	const recipients = input.recipients.map((r) => members.get(r.toLowerCase())!.email);
	const existing = await prisma.aiSpendRiskReportSchedule.findUnique({ where: { databaseConfigId: target.databaseConfigId } });
	const zone = await organisationZone(target.organisationId);
	// Turning it on does not send last month's report at the next tick: the first email covers the month in progress.
	const startAfter = input.enabled && !existing?.enabled ? dueMonthKey(now, zone) : undefined;
	const lastPeriod = startAfter && (!existing?.lastPeriod || existing.lastPeriod < startAfter) ? startAfter : existing?.lastPeriod ?? null;
	await prisma.aiSpendRiskReportSchedule.upsert({
		where: { databaseConfigId: target.databaseConfigId },
		create: {
			organisationId: target.organisationId,
			projectId: target.projectId,
			databaseConfigId: target.databaseConfigId,
			enabled: input.enabled,
			recipients,
			lastPeriod,
			updatedByUserId: userId,
		},
		update: { enabled: input.enabled, recipients, lastPeriod, lastError: null, updatedByUserId: userId },
	});
	await recordAuditEvent({
		action: "report.ai_spend_risk.schedule.update",
		category: "change",
		targetType: "ai_spend_risk_report_schedule",
		targetId: target.databaseConfigId,
		// Counts, never the addresses.
		metadata: { tenantId: target.databaseConfigId, enabled: input.enabled, recipients: recipients.length, wasEnabled: !!existing?.enabled },
	}).catch(() => undefined);
	return readSchedule(target, true, now);
}

// ------------------------------------------------------------- the monthly job

export type ScheduleRunSummary = { due: number; sent: number; skipped: number; failed: number; busy: number };

type ScheduleRow = NonNullable<Awaited<ReturnType<typeof prisma.aiSpendRiskReportSchedule.findFirst>>>;

export type SendDeps = {
	/** Builds and sends one report; returns how many it was sent to. Replaced in tests. */
	send: (row: ScheduleRow, key: string, zone: string, now: Date) => Promise<number>;
};

async function claim(row: ScheduleRow, key: string, now: Date): Promise<boolean> {
	const { count } = await prisma.aiSpendRiskReportSchedule.updateMany({
		where: {
			id: row.id,
			enabled: true,
			OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
			AND: [{ OR: [{ lastPeriod: null }, { lastPeriod: { lt: key } }] }],
		},
		data: { lockedUntil: new Date(now.getTime() + SEND_LEASE_MS) },
	});
	return count > 0;
}

/** Sends every enabled schedule's report for the month due at `now`, once each. Never throws. */
export async function runDueReports({ now = new Date(), limit = REPORTS_PER_TICK, deps = { send: sendScheduledReport } }: { now?: Date; limit?: number; deps?: SendDeps } = {}): Promise<ScheduleRunSummary> {
	const summary: ScheduleRunSummary = { due: 0, sent: 0, skipped: 0, failed: 0, busy: 0 };
	const rows = await prisma.aiSpendRiskReportSchedule.findMany({ where: { enabled: true }, orderBy: [{ lastSentAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: 1000 });
	const zones = new Map<string, string>();
	for (const row of rows) {
		if (summary.due >= limit) break;
		const zone = zones.get(row.organisationId) ?? (await organisationZone(row.organisationId).catch(() => "UTC"));
		zones.set(row.organisationId, zone);
		const key = dueMonthKey(now, zone);
		if (row.lastPeriod && row.lastPeriod >= key) continue;
		if (row.attemptPeriod === key && row.attempts >= MAX_ATTEMPTS) {
			summary.skipped++;
			continue;
		}
		summary.due++;
		if (!(await claim(row, key, now))) {
			summary.busy++;
			continue;
		}
		const attempts = row.attemptPeriod === key ? row.attempts + 1 : 1;
		try {
			const sentTo = await deps.send(row, key, zone, now);
			await prisma.aiSpendRiskReportSchedule.update({
				where: { id: row.id },
				data: { lastPeriod: key, lastSentAt: now, lastError: sentTo ? null : getMessage().AI_SPEND_RISK_NO_ELIGIBLE_RECIPIENTS, attemptPeriod: key, attempts, lockedUntil: null },
			});
			if (sentTo) summary.sent++;
			else summary.skipped++;
		} catch (err) {
			summary.failed++;
			const reason = err instanceof ScheduleError ? err.message : getMessage().AI_SPEND_RISK_SEND_FAILED;
			consoleLog(`AI spend & risk report was not sent: ${err instanceof Error ? err.name : "error"}`);
			await prisma.aiSpendRiskReportSchedule
				.update({ where: { id: row.id }, data: { lastError: reason, attemptPeriod: key, attempts, lockedUntil: null } })
				.catch(() => undefined);
		}
	}
	return summary;
}

/** Builds the month's report (people pseudonymised) and emails it with the PDF and HTML attached. Returns the recipients' count. */
export async function sendScheduledReport(row: ScheduleRow, key: string, zone: string, now: Date): Promise<number> {
	const m = getMessage();
	const members = await eligibleMembers(row.organisationId, now);
	const to = row.recipients.map((r) => members.get(r.toLowerCase())?.email).filter((r): r is string => !!r);
	if (!to.length) return 0;
	const transport = await getEmailTransport();
	if (!transport) throw new ScheduleError(m.AI_SPEND_RISK_EMAIL_UNAVAILABLE);
	const period = monthPeriod(key, zone);
	if (!period) throw new ScheduleError(m.AI_SPEND_RISK_SEND_FAILED);
	const target = { organisationId: row.organisationId, projectId: row.projectId, databaseConfigId: row.databaseConfigId };
	const data = await gatherAiSpendRiskData(target, period, { showPeople: false, now });
	const { model, recommendations } = buildAiSpendRiskModel(data, { showPeople: false });
	const [pdf, html] = await Promise.all([renderAiSpendRiskPdf(model, now), Promise.resolve(renderAiSpendRiskHtml(model))]);
	const money = moneyIn(data.currency);
	const organisation = plain(data.organisationName) || m.INVITATION_EMAIL_FALLBACK_ORGANISATION;
	const lines = [
		m.AI_SPEND_RISK_EMAIL_INTRO(organisation, key),
		data.spend ? m.AI_SPEND_RISK_EMAIL_SPEND(money(data.spend.total)) : "",
		...recommendations.slice(0, 5).map((r) => `• ${r.finding}`),
	].filter(Boolean);
	const link = `${appUrl()}/reports`;
	await transport.send({
		to,
		subject: m.AI_SPEND_RISK_EMAIL_SUBJECT(organisation, key),
		text: `${lines.join("\n")}\n\n${m.AI_SPEND_RISK_EMAIL_ATTACHED}\n${m.AI_SPEND_RISK_EMAIL_ACTION}: ${link}`,
		html: `${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}<p>${escapeHtml(m.AI_SPEND_RISK_EMAIL_ATTACHED)}</p><p><a href="${escapeHtml(link)}">${escapeHtml(m.AI_SPEND_RISK_EMAIL_ACTION)}</a></p>`,
		attachments: [
			{ filename: reportFileName(data, "pdf"), contentType: "application/pdf", content: pdf },
			{ filename: reportFileName(data, "html"), contentType: "text/html; charset=utf-8", content: new TextEncoder().encode(html) },
		],
	});
	await recordAuditEvent({
		action: "report.ai_spend_risk.email",
		category: "access",
		targetType: "ai_spend_risk_report",
		targetId: row.databaseConfigId,
		metadata: { tenantId: row.databaseConfigId, period: key, recipients: to.length },
	}).catch(() => undefined);
	return to.length;
}
