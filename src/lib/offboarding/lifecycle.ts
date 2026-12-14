import prisma from "@/lib/prisma";

// An organisation's life after it is closed.
//
// The terms promise: "You may export your data at any time. On termination we
// delete it within 30 days, except where a longer period is required by law or
// a legal hold you have placed is still in force."
//
// So closing sets two dates: when it was closed, and when its data is due to
// be deleted (30 days later). In between the organisation is read-only — no
// new telemetry, no changes — but it can still be read and exported, and its
// owner can change their mind. The deletion job (deletion.ts) does the rest.

export const RETENTION_DAYS = 30;
const DAY_MS = 24 * 3600_000;

// SHIELD: plans — idle_free: a free (Personal) organisation closed after a
// long spell with no activity, following a warning (lib/base316/idle-cleanup.ts).
export type TerminationReason = "owner_closed" | "subscription_ended" | "idle_free";

export type OrganisationLifecycle = {
	status: "active" | "closing";
	terminatedAt: Date | null;
	terminationReason: string | null;
	deletionScheduledFor: Date | null;
	deletionBlockedReason: string | null;
	deletionCheckedAt: Date | null;
};

export function deletionDateFor(terminatedAt: Date, days = RETENTION_DAYS): Date {
	return new Date(terminatedAt.getTime() + days * DAY_MS);
}

export async function organisationLifecycle(organisationId: string): Promise<OrganisationLifecycle | null> {
	const org = await prisma.organisation.findUnique({
		where: { id: organisationId },
		select: {
			terminatedAt: true,
			terminationReason: true,
			deletionScheduledFor: true,
			deletionBlockedReason: true,
			deletionCheckedAt: true,
		},
	});
	if (!org) return null;
	return {
		status: org.terminatedAt ? "closing" : "active",
		terminatedAt: org.terminatedAt,
		terminationReason: org.terminationReason,
		deletionScheduledFor: org.deletionScheduledFor,
		deletionBlockedReason: org.deletionBlockedReason,
		deletionCheckedAt: org.deletionCheckedAt,
	};
}

/**
 * Close an organisation. Idempotent: closing one that is already closing
 * keeps the first date, so a repeated webhook or a double click can never
 * push deletion later — or bring it forward.
 *
 * `immediate` makes the data due now rather than in 30 days. Only a
 * self-hosted owner is offered it (the route decides); a legal hold still
 * stops the deletion either way.
 */
export async function closeOrganisation(input: {
	organisationId: string;
	reason: TerminationReason;
	actorUserId?: string;
	immediate?: boolean;
	now?: Date;
}): Promise<{ changed: boolean; lifecycle: OrganisationLifecycle | null }> {
	const now = input.now ?? new Date();
	const current = await organisationLifecycle(input.organisationId);
	if (!current) return { changed: false, lifecycle: null };

	if (current.terminatedAt) {
		// Already closing. Asking for immediate deletion may bring the date
		// forward (never later); anything else leaves it as it was.
		if (input.immediate && current.deletionScheduledFor && current.deletionScheduledFor > now) {
			await prisma.organisation.update({
				where: { id: input.organisationId },
				data: { deletionScheduledFor: now },
			});
			return { changed: true, lifecycle: await organisationLifecycle(input.organisationId) };
		}
		return { changed: false, lifecycle: current };
	}

	// Conditional, so two closes racing each other cannot both set the dates.
	const result = await prisma.organisation.updateMany({
		where: { id: input.organisationId, terminatedAt: null },
		data: {
			terminatedAt: now,
			terminationReason: input.reason,
			terminatedByUserId: input.actorUserId ?? null,
			deletionScheduledFor: input.immediate ? now : deletionDateFor(now),
			deletionBlockedReason: null,
			deletionCheckedAt: null,
		},
	});
	forgetReadOnly(input.organisationId);
	return { changed: result.count > 0, lifecycle: await organisationLifecycle(input.organisationId) };
}

/**
 * Undo a closure before the data is deleted. `onlyReason` limits it to one
 * kind: a resubscription reopens an organisation its lapsed subscription
 * closed, but never one its owner closed on purpose.
 */
export async function reopenOrganisation(
	organisationId: string,
	onlyReason?: TerminationReason
): Promise<boolean> {
	const result = await prisma.organisation.updateMany({
		where: {
			id: organisationId,
			terminatedAt: { not: null },
			...(onlyReason ? { terminationReason: onlyReason } : {}),
		},
		data: {
			terminatedAt: null,
			terminationReason: null,
			terminatedByUserId: null,
			deletionScheduledFor: null,
			deletionBlockedReason: null,
			deletionCheckedAt: null,
		},
	});
	forgetReadOnly(organisationId);
	return result.count > 0;
}

// ------------------------------------------------------------ read-only checks
//
// Asked on every collector write and every API-key request, so answers are
// kept for a short while. A closure is not a security boundary measured in
// seconds; a minute's delay in the ingest stopping is fine, and the cache is
// cleared on this pod the moment the closure happens.

const CACHE_MS = 60_000;
const orgCache = new Map<string, { closed: boolean; at: number }>();
const configCache = new Map<string, { organisationId: string | null; at: number }>();

function forgetReadOnly(organisationId: string) {
	orgCache.delete(organisationId);
}

/** Test hook. */
export function resetReadOnlyCache() {
	orgCache.clear();
	configCache.clear();
}

export async function isOrganisationReadOnly(organisationId: string | null | undefined): Promise<boolean> {
	if (!organisationId) return false;
	const hit = orgCache.get(organisationId);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.closed;
	// Fails open: a lookup error must not take ingestion down with it.
	const org = await Promise.resolve()
		.then(() => prisma.organisation.findUnique({ where: { id: organisationId }, select: { terminatedAt: true } }))
		.catch(() => null);
	const closed = Boolean(org?.terminatedAt);
	orgCache.set(organisationId, { closed, at: Date.now() });
	return closed;
}

/** Whether the organisation a database config belongs to is closing. */
export async function isDatabaseConfigReadOnly(databaseConfigId: string | null | undefined): Promise<boolean> {
	if (!databaseConfigId) return false;
	let entry = configCache.get(databaseConfigId);
	if (!entry || Date.now() - entry.at >= CACHE_MS) {
		const config = await Promise.resolve()
			.then(() =>
				prisma.databaseConfig.findUnique({
					where: { id: databaseConfigId },
					select: { project: { select: { organisationId: true } } },
				})
			)
			.catch(() => null);
		entry = { organisationId: config?.project?.organisationId ?? null, at: Date.now() };
		configCache.set(databaseConfigId, entry);
	}
	return isOrganisationReadOnly(entry.organisationId);
}
