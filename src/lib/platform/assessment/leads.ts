import { createHash } from "crypto";
import { emailSetup, getEmailTransport } from "@/lib/alerts/email/transport";
import prisma from "@/lib/prisma";
import { renderLeadNotification, renderReminderEmail, renderReportEmail, unsubscribeLink } from "@/lib/platform/assessment/email";
import type { ReportRequest } from "@/lib/platform/assessment/request";

// SHIELD: assessment leads — what is kept when a visitor asks for their report.
//
// Kept: the address, the company they typed, their role, the overall score and
// band, the three weakest areas, and their choices (follow-up, reminder). Not
// kept: the eighteen answers. The report email carries a link that rebuilds
// the full report from the answers in its address, so the server never needs
// them after sending.
//
// Run daily with the alerts retention job (/api/alerting/cron/retention):
// due reminders are sent once, and rows older than RETENTION_DAYS deleted.

type Env = Record<string, string | undefined>;

export const REMIND_AFTER_DAYS = 90;
export const RETENTION_DAYS = 730;
const REMINDERS_PER_RUN = 200;
const DAY_MS = 86_400_000;

/** A stable key for an address, for rate limits that should not hold the address itself. */
export function emailKey(email: string): string {
	return createHash("sha256").update(email).digest("hex").slice(0, 32);
}

function notifyAddresses(env: Env): string[] {
	return (env.SHIELD360_ASSESSMENT_NOTIFY_TO || "")
		.split(",")
		.map((a) => a.trim())
		.filter((a) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(a));
}

export function assessmentEmailAvailable(env: Env = process.env): boolean {
	return emailSetup(env).available;
}

/**
 * Records the lead and sends the report. Returns false when the report could
 * not be sent; the row is then removed, since nothing was delivered. Never
 * logs the address.
 */
export async function sendAssessmentReport(input: ReportRequest, { env = process.env, now = new Date() }: { env?: Env; now?: Date } = {}): Promise<boolean> {
	const transport = await getEmailTransport(env);
	if (!transport) return false;

	// A reminder needs a working unsubscribe link; without a secret, none is promised.
	const canRemind = input.remind && unsubscribeLink("probe", env) !== null;
	const lead = await prisma.assessmentLead.create({
		data: {
			email: input.email,
			company: input.company,
			role: input.result.role,
			score: input.result.overall,
			band: input.result.band,
			weakest: input.result.weakest,
			followUp: input.followUp,
			followUpAt: input.followUp ? now : null,
			remindAt: canRemind ? new Date(now.getTime() + REMIND_AFTER_DAYS * DAY_MS) : null,
		},
		select: { id: true },
	});

	try {
		await transport.send(
			renderReportEmail({ to: input.email, result: input.result, remind: canRemind, unsubscribe: unsubscribeLink(lead.id, env) }, env)
		);
	} catch (error) {
		console.error(`Assessment report was not sent: ${error instanceof Error ? error.name : "error"}`);
		await prisma.assessmentLead.delete({ where: { id: lead.id } }).catch(() => undefined);
		return false;
	}
	await prisma.assessmentLead.update({ where: { id: lead.id }, data: { reportSentAt: now } });

	const notify = notifyAddresses(env);
	if (notify.length) {
		try {
			await transport.send(
				renderLeadNotification({ to: notify, email: input.email, company: input.company, result: input.result, followUp: input.followUp, remind: canRemind })
			);
		} catch (error) {
			console.error(`Assessment lead notification was not sent: ${error instanceof Error ? error.name : "error"}`);
		}
	}
	return true;
}

/** Stops every email to this lead's address: reminders, and consent to follow up. */
export async function unsubscribeAssessmentLead(id: string, now = new Date()): Promise<boolean> {
	const lead = await prisma.assessmentLead.findUnique({ where: { id }, select: { email: true } });
	if (!lead) return false;
	await prisma.assessmentLead.updateMany({
		where: { email: lead.email },
		data: { unsubscribedAt: now, followUp: false, remindAt: null },
	});
	return true;
}

export async function runAssessmentLeadRetention({ env = process.env, now = new Date() }: { env?: Env; now?: Date } = {}) {
	let remindersSent = 0;
	const transport = await getEmailTransport(env);
	if (transport) {
		const due = await prisma.assessmentLead.findMany({
			where: { remindAt: { lte: now }, remindedAt: null, unsubscribedAt: null },
			select: { id: true, email: true, score: true, band: true },
			orderBy: { remindAt: "asc" },
			take: REMINDERS_PER_RUN,
		});
		for (const lead of due) {
			const unsubscribe = unsubscribeLink(lead.id, env);
			// Marked first: a reminder is sent at most once, even if the send fails.
			await prisma.assessmentLead.update({ where: { id: lead.id }, data: { remindedAt: now } });
			if (!unsubscribe) continue;
			try {
				await transport.send(renderReminderEmail({ to: lead.email, overall: lead.score, band: lead.band, unsubscribe }));
				remindersSent++;
			} catch (error) {
				console.error(`Assessment reminder was not sent: ${error instanceof Error ? error.name : "error"}`);
			}
		}
	}
	const purged = await prisma.assessmentLead.deleteMany({
		where: { createdAt: { lt: new Date(now.getTime() - RETENTION_DAYS * DAY_MS) } },
	});
	return { assessmentRemindersSent: remindersSent, assessmentLeadsDeleted: purged.count };
}
