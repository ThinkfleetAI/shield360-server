import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { backoffDelay, buildMessage, MAX_ATTEMPTS } from "@/lib/alerts/delivery";
import { formatEmail } from "@/lib/alerts/channels/format";
import { getEmailTransport, type EmailTransport } from "@/lib/alerts/email/transport";
import { immediateDeliveryEnabled } from "@/lib/alerts/deliver-now";
import { isDemoOrganisationId } from "@/lib/demo/config";

// SHIELD: incidents — people paged by email (incident_pages).
//
// Claimed and retried exactly like alert deliveries (lib/alerts/delivery.ts):
// a short lease set only if the page is still pending and unleased, retries
// with the same backoff, given up after MAX_ATTEMPTS. A page is sent to the
// member's own address at send time, and only while they are still a member
// of the incident's organisation. A trigger for an incident someone has
// acknowledged or resolved meanwhile is skipped. Each email carries its own
// signed acknowledge and resolve links (lib/incidents/links.ts).

const LEASE_MS = 120_000;

export type PageSummary = { claimed: number; sent: number; retried: number; failed: number; skipped: number };

const ACTION = { trigger: "incident_trigger", acknowledge: "incident_acknowledge", resolve: "incident_resolve" } as const;

export async function processIncidentPages({
	now = new Date(),
	limit = 50,
	incidentIds,
	email,
	random = Math.random,
}: { now?: Date; limit?: number; incidentIds?: string[]; email?: EmailTransport | null; random?: () => number } = {}): Promise<PageSummary> {
	const summary: PageSummary = { claimed: 0, sent: 0, retried: 0, failed: 0, skipped: 0 };
	const unleased = { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] };
	const due = await prisma.incidentPage.findMany({
		where: { status: "pending", nextAttemptAt: { lte: now }, ...unleased, ...(incidentIds ? { incidentId: { in: incidentIds } } : {}) },
		orderBy: { nextAttemptAt: "asc" },
		take: limit,
		include: { incident: true },
	});
	if (!due.length) return summary;
	const transport = email !== undefined ? email : await getEmailTransport();
	const m = getMessage();
	const skip = (id: string, lastError: string) => prisma.incidentPage.update({ where: { id }, data: { status: "skipped", lockedUntil: null, lastError } });

	for (const page of due) {
		const { count } = await prisma.incidentPage.updateMany({
			where: { id: page.id, status: "pending", ...unleased },
			data: { lockedUntil: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 } },
		});
		if (!count) continue;
		summary.claimed += 1;
		const incident = page.incident;
		if (isDemoOrganisationId(incident.organisationId)) {
			await skip(page.id, m.ALERT_DELIVERY_DEMO);
			summary.skipped += 1;
			continue;
		}
		if (page.action === "trigger" && incident.status !== "triggered") {
			await skip(page.id, m.INCIDENT_PAGE_NO_LONGER_NEEDED);
			summary.skipped += 1;
			continue;
		}
		const member = await prisma.organisationUser.findFirst({
			where: { organisationId: incident.organisationId, userId: page.userId },
			select: { user: { select: { email: true } } },
		});
		if (!member?.user?.email) {
			await skip(page.id, m.INCIDENT_PAGE_NOT_A_MEMBER);
			summary.skipped += 1;
			continue;
		}
		if (!transport) {
			await skip(page.id, m.ALERT_EMAIL_UNAVAILABLE);
			summary.skipped += 1;
			continue;
		}
		const attempt = page.attempts + 1;
		try {
			const { incidentMessage } = await import("@/lib/incidents/notify");
			const alert = incident.firstAlertId ? await prisma.alertEvent.findFirst({ where: { id: incident.firstAlertId, organisationId: incident.organisationId } }) : null;
			const project = await prisma.project.findUnique({ where: { id: incident.projectId }, select: { name: true } }).catch(() => null);
			const base = buildMessage(
				alert ?? {
					id: incident.id,
					kind: "incident",
					severity: incident.severity,
					status: incident.status === "resolved" ? "resolved" : "firing",
					title: incident.title,
					body: null,
					link: null,
					firedAt: incident.triggeredAt,
					resolvedAt: incident.resolvedAt,
					occurrences: incident.alertCount,
					value: null,
					projectId: incident.projectId,
					attributes: {},
				},
				ACTION[page.action as keyof typeof ACTION] ?? "incident_trigger",
				page.id,
				project?.name ?? null
			);
			const message = await incidentMessage(base, incident.id, incident.organisationId, { type: "user", id: page.userId }, now);
			if (!message) {
				await skip(page.id, m.INCIDENT_PAGE_NO_LONGER_NEEDED);
				summary.skipped += 1;
				continue;
			}
			await transport.send({ to: [member.user.email], ...formatEmail(message) });
			await prisma.incidentPage.update({ where: { id: page.id }, data: { status: "sent", sentAt: now, lockedUntil: null, lastError: null } });
			summary.sent += 1;
		} catch (err) {
			const name = ((err as { name?: string })?.name || "Error").replace(/[^A-Za-z]/g, "").slice(0, 60) || "Error";
			const permanent = /MessageRejected|MailFromDomainNotVerified|AccountSuspended|SendingPaused|InvalidParameter|BadRequest/i.test(name);
			if (permanent || attempt >= MAX_ATTEMPTS) {
				await prisma.incidentPage.update({ where: { id: page.id }, data: { status: "failed", lockedUntil: null, lastError: m.ALERT_DELIVERY_EMAIL_FAILED(name) } });
				summary.failed += 1;
			} else {
				await prisma.incidentPage.update({
					where: { id: page.id },
					data: { status: "pending", lockedUntil: null, nextAttemptAt: new Date(now.getTime() + backoffDelay(attempt, random)), lastError: m.ALERT_DELIVERY_EMAIL_FAILED(name) },
				});
				summary.retried += 1;
			}
		}
	}
	return summary;
}

// ------------------------------------------------------- send at once

let pending = new Set<string>();
let scheduled = false;
let running: Promise<void> | null = null;

/** Sends the incident's due pages now, without waiting; the job retries. Off under Jest like deliverSoon. */
export function pageSoon(incidentId: string, env: Record<string, string | undefined> = process.env): void {
	if (!incidentId || !immediateDeliveryEnabled(env) || pending.size >= 10_000) return;
	pending.add(incidentId);
	if (scheduled) return;
	scheduled = true;
	setImmediate(() => {
		scheduled = false;
		if (running) return;
		running = (async () => {
			while (pending.size) {
				const ids = Array.from(pending).slice(0, 50);
				ids.forEach((id) => pending.delete(id));
				try {
					await processIncidentPages({ incidentIds: ids });
				} catch (err) {
					consoleLog(`Immediate incident paging failed; the job will retry: ${err instanceof Error ? err.name : "error"}`);
				}
			}
		})().finally(() => {
			running = null;
		});
	});
}

/** For tests. */
export function resetPageSoon() {
	pending = new Set();
	scheduled = false;
	running = null;
}
