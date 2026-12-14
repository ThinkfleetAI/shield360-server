import getMessage from "@/constants/messages";
import { AUDITOR_ROLE_KEY } from "@/lib/rbac/catalog";
import { AUDITOR_MAX_ACTIVE, auditorAccessEnded, type AuditorInvite, type AuditorStatus } from "@/lib/auditor/policy";

// SHIELD: auditor access — inviting an Auditor and turning the invitation into
// a membership. Extends the organisation's own invitation path
// (lib/organisation.ts): somebody with an account is added at once, anybody
// else gets an invitation that carries the environment and expiry and becomes
// the membership when they accept it or sign up.
//
// An Auditor's membership is in one project (the environment's) and linked to
// one database config, read-only. They are never added to the organisation's
// other projects or environments.

const db = async () => (await import("@/lib/prisma")).default;

export class AuditorError extends Error {
	constructor(message: string, readonly status = 400) {
		super(message);
	}
}

/** An environment of the organisation, or null. */
async function environmentIn(organisationId: string, databaseConfigId: string) {
	const prisma = await db();
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { id: true, name: true, environment: true, projectId: true, project: { select: { organisationId: true, name: true } } },
	});
	if (!config?.projectId || config.project?.organisationId !== organisationId) return null;
	return { id: config.id, projectId: config.projectId, environment: config.environment, projectName: config.project.name };
}

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof db>>["$transaction"]>[0]>[0];

/** Auditors whose access has not ended, invitations included. */
async function activeAuditors(tx: Tx, organisationId: string, now: Date) {
	const [members, invitations] = await Promise.all([
		tx.organisationUser.count({ where: { organisationId, role: AUDITOR_ROLE_KEY, accessExpiresAt: { gt: now } } }),
		tx.organisationInvitedUser.count({ where: { organisationId, role: AUDITOR_ROLE_KEY, accessExpiresAt: { gt: now } } }),
	]);
	return members + invitations;
}

/**
 * Serialises auditor invitations per organisation for the rest of the
 * transaction, so two at once cannot both pass the AUDITOR_MAX_ACTIVE count.
 * A transaction-scoped Postgres advisory lock: released on commit or rollback.
 */
async function lockAuditorInvites(tx: Tx, organisationId: string) {
	const key = `shield360.auditor-invite.${organisationId}`;
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

async function insertAuditorMembership(
	tx: Tx,
	input: { organisationId: string; userId: string; expiresAt: Date },
	environment: { id: string; projectId: string }
) {
	const membership = await tx.organisationUser.create({
			data: {
				organisationId: input.organisationId,
				userId: input.userId,
				role: AUDITOR_ROLE_KEY,
				roleId: null,
				isCurrent: false,
				currentProjectId: environment.projectId,
				accessExpiresAt: input.expiresAt,
				scopeDatabaseConfigId: environment.id,
			},
			select: { id: true },
		});
		await tx.projectUser.create({
			data: { projectId: environment.projectId, organisationUserId: membership.id, userId: input.userId },
		});
		await tx.databaseConfigUser.upsert({
			where: { databaseConfigId_userId: { databaseConfigId: environment.id, userId: input.userId } },
			create: { databaseConfigId: environment.id, userId: input.userId, isCurrent: true, canEdit: false, canShare: false, canDelete: false },
			update: { canEdit: false, canShare: false, canDelete: false },
		});
		return membership.id;
}

/**
 * Makes `userId` an Auditor of one environment until `expiresAt`: the
 * membership, its one project and its one read-only database config link.
 */
export async function createAuditorMembership(input: {
	organisationId: string;
	userId: string;
	databaseConfigId: string;
	expiresAt: Date;
}) {
	const m = getMessage();
	const environment = await environmentIn(input.organisationId, input.databaseConfigId);
	if (!environment) throw new AuditorError(m.AUDITOR_INVALID_ENVIRONMENT, 404);
	const { refusesPlatformConfigLink } = await import("@/lib/tenancy/platform-config");
	if (await refusesPlatformConfigLink(environment.id, input.userId)) throw new AuditorError(m.AUDITOR_INVALID_ENVIRONMENT, 404);
	const prisma = await db();
	const alreadyMember = () => new AuditorError(m.USER_ALREADY_ORGANISATION_MEMBER, 409);
	try {
		return await prisma.$transaction(async (tx) => {
			// An Auditor is never somebody's second role: an existing member keeps
			// their membership exactly as it is.
			const member = await tx.organisationUser.findUnique({
				where: { organisationId_userId: { organisationId: input.organisationId, userId: input.userId } },
				select: { id: true },
			});
			if (member) throw alreadyMember();
			return { membershipId: await insertAuditorMembership(tx, input, environment), environment };
		});
	} catch (err) {
		// The membership appeared between the check and the insert: the same
		// refusal. Any other unique violation, or any other fault, is not ours.
		if ((err as { code?: string } | null)?.code === "P2002") {
			const member = await prisma.organisationUser
				.findUnique({
					where: { organisationId_userId: { organisationId: input.organisationId, userId: input.userId } },
					select: { id: true },
				})
				.catch(() => null);
			if (member) throw alreadyMember();
		}
		throw err;
	}
}

/** What accepting an Auditor's invitation did. */
export type AuditorAcceptOutcome = "added" | "ended" | "already_member";

/**
 * Invites an Auditor. Someone with an account becomes an Auditor at once;
 * anybody else gets an invitation. Refuses an existing member (remove them
 * first: an Auditor is never somebody's second role), an existing
 * invitation, an environment outside the organisation and more than
 * AUDITOR_MAX_ACTIVE Auditors at a time.
 */
export async function inviteAuditor(
	organisationId: string,
	invitedByUserId: string,
	invite: AuditorInvite,
	now = new Date()
): Promise<{ id: string; added: boolean; databaseConfigId: string; projectId: string; expiresAt: string }> {
	const m = getMessage();
	const environment = await environmentIn(organisationId, invite.databaseConfigId);
	if (!environment) throw new AuditorError(m.AUDITOR_INVALID_ENVIRONMENT, 404);
	const prisma = await db();
	const existingUser = await prisma.user.findUnique({ where: { email: invite.email }, select: { id: true } });
	const result = { databaseConfigId: environment.id, projectId: environment.projectId, expiresAt: invite.expiresAt.toISOString() };
	if (existingUser) {
		const { refusesDemoUserTarget } = await import("@/lib/demo/membership");
		if (refusesDemoUserTarget(existingUser.id, "organisation.auditor.invite")) throw new AuditorError(m.USER_CANNOT_BE_INVITED, 400);
		const { refusesPlatformConfigLink } = await import("@/lib/tenancy/platform-config");
		if (await refusesPlatformConfigLink(environment.id, existingUser.id)) throw new AuditorError(m.AUDITOR_INVALID_ENVIRONMENT, 404);
	}

	// The count and the insert happen under one per-organisation lock, so two
	// invitations at once cannot both pass the limit.
	return prisma.$transaction(async (tx) => {
		await lockAuditorInvites(tx, organisationId);
		if ((await activeAuditors(tx, organisationId, now)) >= AUDITOR_MAX_ACTIVE) {
			throw new AuditorError(m.AUDITOR_LIMIT_REACHED(AUDITOR_MAX_ACTIVE), 409);
		}
		if (existingUser) {
			const member = await tx.organisationUser.findUnique({
				where: { organisationId_userId: { organisationId, userId: existingUser.id } },
				select: { id: true },
			});
			if (member) throw new AuditorError(m.USER_ALREADY_ORGANISATION_MEMBER, 409);
			const id = await insertAuditorMembership(tx, { organisationId, userId: existingUser.id, expiresAt: invite.expiresAt }, environment);
			return { id, added: true, ...result };
		}
		const pending = await tx.organisationInvitedUser.findUnique({
			where: { organisationId_email: { organisationId, email: invite.email } },
			select: { id: true },
		});
		if (pending) throw new AuditorError(m.USER_ALREADY_INVITED, 409);
		const invitation = await tx.organisationInvitedUser.create({
			data: {
				organisationId,
				email: invite.email,
				invitedByUserId,
				role: AUDITOR_ROLE_KEY,
				accessExpiresAt: invite.expiresAt,
				scopeDatabaseConfigId: environment.id,
			},
			select: { id: true },
		});
		return { id: invitation.id, added: false, ...result };
	});
}

/**
 * Turns an Auditor's invitation into their membership, for the invitation
 * paths in lib/organisation.ts. An invitation whose access has already ended,
 * or whose environment has gone, makes nothing. Somebody who is already a
 * member is refused and keeps their membership untouched; the refusal is
 * audited without the address. The callers delete the invitation either way.
 */
export async function acceptAuditorInvitation(
	invitation: { id?: string; organisationId: string; accessExpiresAt: Date | null; scopeDatabaseConfigId: string | null },
	userId: string,
	now = new Date()
): Promise<AuditorAcceptOutcome> {
	if (auditorAccessEnded(invitation, now)) return "ended";
	try {
		await createAuditorMembership({
			organisationId: invitation.organisationId,
			userId,
			databaseConfigId: invitation.scopeDatabaseConfigId!,
			expiresAt: invitation.accessExpiresAt!,
		});
		return "added";
	} catch (err) {
		if (!(err instanceof AuditorError)) throw err;
		if (err.status !== 409) return "ended";
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(
			{
				category: "access",
				action: "auditor.invitation.refused",
				outcome: "denied",
				targetType: "auditor_access",
				targetId: invitation.id,
				metadata: { reason: "already_member", tenantId: invitation.scopeDatabaseConfigId ?? undefined },
			},
			{ actorType: "user", actorId: userId, organisationId: invitation.organisationId }
		);
		return "already_member";
	}
}

export type AuditorRow = {
	/** The membership id, or the invitation id while pending. */
	id: string;
	userId: string | null;
	email: string;
	name: string | null;
	status: AuditorStatus;
	expiresAt: string | null;
	databaseConfigId: string | null;
	environment: string | null;
	projectName: string | null;
	createdAt: string;
};

/** Every Auditor of the organisation and every pending Auditor invitation, newest first. */
export async function listAuditors(organisationId: string, now = new Date()): Promise<AuditorRow[]> {
	const prisma = await db();
	const [members, invitations] = await Promise.all([
		prisma.organisationUser.findMany({
			where: { organisationId, role: AUDITOR_ROLE_KEY },
			select: {
				id: true,
				userId: true,
				accessExpiresAt: true,
				scopeDatabaseConfigId: true,
				createdAt: true,
				user: { select: { email: true, name: true } },
			},
			orderBy: { createdAt: "desc" },
			take: 200,
		}),
		prisma.organisationInvitedUser.findMany({
			where: { organisationId, role: AUDITOR_ROLE_KEY },
			select: { id: true, email: true, accessExpiresAt: true, scopeDatabaseConfigId: true, createdAt: true },
			orderBy: { createdAt: "desc" },
			take: 200,
		}),
	]);
	const configIds = Array.from(
		new Set([...members, ...invitations].map((r) => r.scopeDatabaseConfigId).filter((id): id is string => !!id))
	);
	const configs = configIds.length
		? await prisma.databaseConfig.findMany({
				where: { id: { in: configIds }, project: { organisationId } },
				select: { id: true, environment: true, project: { select: { name: true } } },
			})
		: [];
	const byId = new Map(configs.map((c) => [c.id, c]));
	const place = (id: string | null) => {
		const config = id ? byId.get(id) : undefined;
		return { databaseConfigId: config ? config.id : null, environment: config?.environment ?? null, projectName: config?.project?.name ?? null };
	};
	return [
		...members.map((row) => ({
			id: row.id,
			userId: row.userId,
			email: row.user.email,
			name: row.user.name,
			status: (auditorAccessEnded({ ...row, scopeDatabaseConfigId: byId.has(row.scopeDatabaseConfigId || "") ? row.scopeDatabaseConfigId : null }, now)
				? "expired"
				: "active") as AuditorStatus,
			expiresAt: row.accessExpiresAt ? row.accessExpiresAt.toISOString() : null,
			...place(row.scopeDatabaseConfigId),
			createdAt: row.createdAt.toISOString(),
		})),
		...invitations.map((row) => ({
			id: row.id,
			userId: null,
			email: row.email,
			name: null,
			status: (auditorAccessEnded(row, now) ? "expired" : "pending") as AuditorStatus,
			expiresAt: row.accessExpiresAt ? row.accessExpiresAt.toISOString() : null,
			...place(row.scopeDatabaseConfigId),
			createdAt: row.createdAt.toISOString(),
		})),
	];
}

/** The organisation's environments an Auditor may be given, for the invite form. */
export async function auditorEnvironments(organisationId: string) {
	const prisma = await db();
	const configs = await prisma.databaseConfig.findMany({
		where: { project: { organisationId } },
		select: { id: true, environment: true, project: { select: { id: true, name: true } } },
		orderBy: [{ createdAt: "asc" }],
		take: 500,
	});
	return configs.map((c) => ({ databaseConfigId: c.id, environment: c.environment, projectId: c.project?.id ?? null, projectName: c.project?.name ?? "" }));
}
