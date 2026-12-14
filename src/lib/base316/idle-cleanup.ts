import prisma from "@/lib/prisma";
import { writeAuditEvent } from "@/lib/audit/record";
import { closeOrganisation } from "@/lib/offboarding/lifecycle";
import { IDLE_CLEANUP, numberFromEnv } from "@/lib/base316/plans";
import { sendIdleWarning } from "@/lib/mail/plan-notices";

// Closing free (Personal) organisations nobody uses.
//
// Activity is the latest of: somebody viewing the app (lastActivityAt, written
// at most hourly by the layout), any of its devices reporting, and the
// organisation's creation. After warnAfterDays without any, the owners are
// warned; once closeAfterDays have passed *and* the warning is at least the
// difference old, the organisation is closed through the ordinary closure
// flow (30 days' retention, cancellable by the owner, then deleted). Activity
// after the warning clears it. Paid organisations are never touched here.

const DAY_MS = 24 * 60 * 60 * 1000;

export function idleSettings(env: Record<string, string | undefined> = process.env) {
	const warnAfterDays = numberFromEnv("SHIELD360_FREE_IDLE_WARN_DAYS", IDLE_CLEANUP.warnAfterDays, env);
	const closeAfterDays = Math.max(
		warnAfterDays + 1,
		numberFromEnv("SHIELD360_FREE_IDLE_CLOSE_DAYS", IDLE_CLEANUP.closeAfterDays, env)
	);
	return { warnAfterDays, closeAfterDays };
}

export type IdleOutcome = { checked: number; warned: number; closed: number; errors: number };

async function lastDeviceSeen(organisationId: string): Promise<Date | null> {
	const device = await prisma.collectorDevice.findFirst({
		where: { databaseConfig: { project: { organisationId } }, lastSeenAt: { not: null } },
		orderBy: { lastSeenAt: "desc" },
		select: { lastSeenAt: true },
	});
	return device?.lastSeenAt ?? null;
}

export async function runIdleCleanup(now = new Date()): Promise<IdleOutcome> {
	const { warnAfterDays, closeAfterDays } = idleSettings();
	const warnBefore = new Date(now.getTime() - warnAfterDays * DAY_MS);
	const outcome: IdleOutcome = { checked: 0, warned: 0, closed: 0, errors: 0 };

	// Candidates by the cheap signal first; devices are checked per organisation.
	const candidates = await prisma.organisationPlan.findMany({
		where: {
			plan: "personal",
			organisation: { terminatedAt: null, createdAt: { lt: warnBefore } },
			OR: [{ lastActivityAt: null }, { lastActivityAt: { lt: warnBefore } }],
		},
		select: {
			organisationId: true,
			lastActivityAt: true,
			idleWarnedAt: true,
			organisation: { select: { name: true, createdAt: true } },
		},
		take: 500,
	});

	const { isDemoOrganisationId } = await import("@/lib/demo/config");
	for (const candidate of candidates) {
		const organisationId = candidate.organisationId;
		if (isDemoOrganisationId(organisationId)) continue;
		outcome.checked += 1;
		try {
			const seen = [candidate.lastActivityAt, candidate.organisation.createdAt, await lastDeviceSeen(organisationId)]
				.filter((d): d is Date => d instanceof Date)
				.map((d) => d.getTime());
			const lastActive = Math.max(...seen);
			const idleDays = Math.floor((now.getTime() - lastActive) / DAY_MS);
			if (idleDays < warnAfterDays) continue;

			const warnedLongEnough =
				candidate.idleWarnedAt &&
				candidate.idleWarnedAt.getTime() > lastActive &&
				now.getTime() - candidate.idleWarnedAt.getTime() >= (closeAfterDays - warnAfterDays) * DAY_MS;

			if (idleDays >= closeAfterDays && warnedLongEnough) {
				const { changed } = await closeOrganisation({ organisationId, reason: "idle_free", now });
				if (changed) {
					outcome.closed += 1;
					await writeAuditEvent(
						{
							category: "change",
							action: "organisation.close",
							outcome: "success",
							targetType: "organisation",
							targetId: organisationId,
							metadata: { source: "plans", reason: "idle_free", idleDays },
						},
						{ actorType: "system", organisationId }
					);
				}
				continue;
			}

			if (!candidate.idleWarnedAt || candidate.idleWarnedAt.getTime() <= lastActive) {
				const owners = await prisma.organisationUser.findMany({
					where: { organisationId, role: "owner" },
					select: { user: { select: { email: true } } },
				});
				await sendIdleWarning({
					to: owners.map((o) => o.user.email).filter(Boolean),
					organisationName: candidate.organisation.name,
					idleDays,
					closeInDays: closeAfterDays - warnAfterDays,
				});
				// Recorded even when no email could be sent, so the closure still
				// waits the full gap after this point.
				await prisma.organisationPlan.update({ where: { organisationId }, data: { idleWarnedAt: now } });
				outcome.warned += 1;
			}
		} catch (error) {
			outcome.errors += 1;
			console.error(`Idle cleanup of ${organisationId} failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return outcome;
}
