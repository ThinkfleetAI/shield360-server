import getMessage from "@/constants/messages";
import { PROVIDER_ROLE_KEY } from "@/lib/rbac/catalog";
import {
	PROVIDER_GRANT_MAX_STAFF,
	providerGrantEnded,
	providerGrantStatus,
	type GrantChange,
	type GrantInput,
	type ProviderGrantStatus,
} from "@/lib/managed/policy";
import { managedProvider } from "@/lib/managed/providers";
// SHIELD: managed tiers.
import { effectiveTargets, tierOf, type ManagedTier, type ResponseTargets } from "@/lib/managed/tiers";
import { Prisma } from "@prisma/client";

// SHIELD: managed services — letting a monitoring provider in, and out.
//
// A grant names the provider, an expiry and the provider's staff by email.
// Somebody with an account becomes a provider member at once; anybody else
// gets an invitation that becomes the membership when they accept it or sign
// up (lib/organisation.ts). A provider member is in every project and linked
// to every environment read-only, so they can watch the whole organisation;
// what they may do there is the provider role's and nothing more
// (rbac/permissions.ts, access.ts).
//
// Revoking removes every membership and invitation at once. An expired grant
// lets nobody in (checked on every request) and is cleaned up when revoked
// or replaced.

const db = async () => (await import("@/lib/prisma")).default;

export class ManagedError extends Error {
	constructor(message: string, readonly status = 400) {
		super(message);
	}
}

type Db = Awaited<ReturnType<typeof db>>;
type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];

/** Serialises changes to one organisation's grants for the rest of the transaction. */
async function lockGrants(tx: Tx, organisationId: string) {
	const key = `shield360.provider-grant.${organisationId}`;
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/**
 * Puts a provider member in every project of the organisation and links
 * them to every environment, read-only. Run after the membership exists;
 * new projects pick them up as they do every member (lib/organisation.ts).
 */
export async function linkProviderMember(organisationId: string, userId: string) {
	const prisma = await db();
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { id: true, role: true, currentProjectId: true },
	});
	if (!membership || membership.role !== PROVIDER_ROLE_KEY) return;
	const projects = await prisma.project.findMany({
		where: { organisationId },
		select: { id: true },
		orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
	});
	for (const project of projects) {
		await prisma.projectUser.upsert({
			where: { projectId_organisationUserId: { projectId: project.id, organisationUserId: membership.id } },
			create: { projectId: project.id, organisationUserId: membership.id, userId },
			update: {},
		});
	}
	if (!membership.currentProjectId && projects[0]) {
		await prisma.organisationUser.update({ where: { id: membership.id }, data: { currentProjectId: projects[0].id } });
	}
	const configs = await prisma.databaseConfig.findMany({
		where: { project: { organisationId } },
		select: { id: true },
		orderBy: { createdAt: "asc" },
	});
	const { refusesPlatformConfigLink } = await import("@/lib/tenancy/platform-config");
	for (const config of configs) {
		if (await refusesPlatformConfigLink(config.id, userId)) continue;
		await prisma.databaseConfigUser.upsert({
			where: { databaseConfigId_userId: { databaseConfigId: config.id, userId } },
			create: { databaseConfigId: config.id, userId, isCurrent: false, canEdit: false, canShare: false, canDelete: false },
			update: { canEdit: false, canShare: false, canDelete: false },
		});
	}
}

type StaffOutcome = { email: string; added: boolean };

/** Names one of the provider's staff on a grant: a membership now, or an invitation. */
async function addStaff(tx: Tx, grant: { id: string; organisationId: string }, email: string, invitedByUserId: string): Promise<StaffOutcome & { userId?: string }> {
	const m = getMessage();
	const user = await tx.user.findUnique({ where: { email }, select: { id: true } });
	if (user) {
		const { refusesDemoUserTarget } = await import("@/lib/demo/membership");
		if (refusesDemoUserTarget(user.id, "organisation.provider.invite")) throw new ManagedError(m.USER_CANNOT_BE_INVITED, 400);
		const member = await tx.organisationUser.findUnique({
			where: { organisationId_userId: { organisationId: grant.organisationId, userId: user.id } },
			select: { role: true, providerGrantId: true },
		});
		// Already on this grant: nothing to do. Anybody else who belongs here
		// keeps their membership: a provider's access is never somebody's second role.
		if (member?.role === PROVIDER_ROLE_KEY && member.providerGrantId === grant.id) return { email, added: true, userId: user.id };
		if (member) throw new ManagedError(m.MANAGED_STAFF_ALREADY_MEMBER(email), 409);
		await tx.organisationUser.create({
			data: {
				organisationId: grant.organisationId,
				userId: user.id,
				role: PROVIDER_ROLE_KEY,
				roleId: null,
				isCurrent: false,
				providerGrantId: grant.id,
			},
			select: { id: true },
		});
		return { email, added: true, userId: user.id };
	}
	const pending = await tx.organisationInvitedUser.findUnique({
		where: { organisationId_email: { organisationId: grant.organisationId, email } },
		select: { role: true, providerGrantId: true },
	});
	if (pending?.role === PROVIDER_ROLE_KEY && pending.providerGrantId === grant.id) return { email, added: false };
	if (pending) throw new ManagedError(m.USER_ALREADY_INVITED, 409);
	await tx.organisationInvitedUser.create({
		data: { organisationId: grant.organisationId, email, invitedByUserId, role: PROVIDER_ROLE_KEY, providerGrantId: grant.id },
		select: { id: true },
	});
	return { email, added: false };
}

async function staffCount(tx: Tx, grantId: string) {
	const [members, invitations] = await Promise.all([
		tx.organisationUser.count({ where: { providerGrantId: grantId } }),
		tx.organisationInvitedUser.count({ where: { providerGrantId: grantId } }),
	]);
	return members + invitations;
}

/** Grants that still let somebody in, for the one-at-a-time rule. */
async function activeGrantFor(tx: Tx, organisationId: string, providerKey: string, now: Date) {
	const grants = await tx.providerGrant.findMany({
		where: { organisationId, providerKey, revokedAt: null, expiresAt: { gt: now } },
		select: { id: true },
		take: 1,
	});
	return grants[0] ?? null;
}

export type GrantResult = { id: string; providerKey: string; expiresAt: string; staff: StaffOutcome[]; tier?: ManagedTier };

/** SHIELD: managed tiers — a target override as stored: JSON, or SQL null to clear it. */
const storedTargets = (targets: Partial<ResponseTargets> | null) => (targets && Object.keys(targets).length ? (targets as Prisma.InputJsonValue) : Prisma.DbNull);

/**
 * Lets a provider in. One grant per provider at a time: change the one there
 * is, or revoke it first. Refuses an address that already belongs to the
 * organisation in any other way, and more than PROVIDER_GRANT_MAX_STAFF staff.
 */
export async function createGrant(organisationId: string, grantedByUserId: string, input: GrantInput, now = new Date()): Promise<GrantResult> {
	const m = getMessage();
	const prisma = await db();
	const result = await prisma.$transaction(async (tx) => {
		await lockGrants(tx, organisationId);
		if (await activeGrantFor(tx, organisationId, input.provider.key, now)) throw new ManagedError(m.MANAGED_GRANT_EXISTS, 409);
		const grant = await tx.providerGrant.create({
			data: {
				organisationId,
				providerKey: input.provider.key,
				expiresAt: input.expiresAt,
				grantedByUserId,
				// SHIELD: managed tiers.
				tier: input.tier,
				responseTargets: storedTargets(input.responseTargets),
			},
			select: { id: true, organisationId: true },
		});
		const staff: (StaffOutcome & { userId?: string })[] = [];
		for (const email of input.staff) staff.push(await addStaff(tx, grant, email, grantedByUserId));
		return { grant, staff };
	});
	for (const s of result.staff) if (s.userId) await linkProviderMember(organisationId, s.userId);
	return {
		id: result.grant.id,
		providerKey: input.provider.key,
		expiresAt: input.expiresAt.toISOString(),
		staff: result.staff.map(({ email, added }) => ({ email, added })),
		tier: input.tier,
	};
}

async function grantOf(tx: Tx, organisationId: string, grantId: string) {
	const grant = await tx.providerGrant.findUnique({
		where: { id: grantId },
		select: { id: true, organisationId: true, providerKey: true, expiresAt: true, revokedAt: true },
	});
	// Another organisation's grant reads as missing, never as usable.
	return grant && grant.organisationId === organisationId ? grant : null;
}

/** The provider a stored grant names, for validating a change to it. */
export async function grantProvider(organisationId: string, grantId: string) {
	const prisma = await db();
	const grant = await prisma.providerGrant.findUnique({ where: { id: grantId }, select: { organisationId: true, providerKey: true } });
	if (!grant || grant.organisationId !== organisationId) return null;
	return managedProvider(grant.providerKey);
}

/**
 * Extends or shortens a grant, and adds or removes staff. A revoked grant
 * cannot be changed; an expired one can be extended. Removing somebody
 * removes their membership or invitation.
 */
export async function updateGrant(organisationId: string, grantId: string, userId: string, change: GrantChange): Promise<GrantResult> {
	const m = getMessage();
	const prisma = await db();
	const result = await prisma.$transaction(async (tx) => {
		await lockGrants(tx, organisationId);
		const grant = await grantOf(tx, organisationId, grantId);
		if (!grant) throw new ManagedError(m.MANAGED_GRANT_NOT_FOUND, 404);
		if (grant.revokedAt) throw new ManagedError(m.MANAGED_GRANT_REVOKED, 409);
		if (change.expiresAt) {
			await tx.providerGrant.update({ where: { id: grant.id }, data: { expiresAt: change.expiresAt } });
		}
		// SHIELD: managed tiers — a new tier or targets apply to findings opened from now on.
		if (change.tier || change.responseTargets !== undefined) {
			await tx.providerGrant.update({
				where: { id: grant.id },
				data: { ...(change.tier ? { tier: change.tier } : {}), ...(change.responseTargets !== undefined ? { responseTargets: storedTargets(change.responseTargets) } : {}) },
			});
		}
		const removedUserIds: string[] = [];
		for (const email of change.removeStaff) {
			const member = await tx.organisationUser.findFirst({
				where: { organisationId, providerGrantId: grant.id, user: { email } },
				select: { userId: true },
			});
			if (member) removedUserIds.push(member.userId);
			await tx.organisationInvitedUser.deleteMany({ where: { organisationId, providerGrantId: grant.id, email } });
		}
		const staff: (StaffOutcome & { userId?: string })[] = [];
		for (const email of change.addStaff) staff.push(await addStaff(tx, grant, email, userId));
		const remaining = (await staffCount(tx, grant.id)) - removedUserIds.length;
		if (remaining > PROVIDER_GRANT_MAX_STAFF) throw new ManagedError(m.MANAGED_STAFF_LIMIT(PROVIDER_GRANT_MAX_STAFF), 409);
		return { grant, staff, removedUserIds, expiresAt: change.expiresAt ?? grant.expiresAt };
	});
	const { removeOrganisationMemberAsSystem } = await import("@/lib/organisation");
	for (const removed of result.removedUserIds) await removeOrganisationMemberAsSystem(organisationId, removed);
	for (const s of result.staff) if (s.userId) await linkProviderMember(organisationId, s.userId);
	return {
		id: result.grant.id,
		providerKey: result.grant.providerKey,
		expiresAt: result.expiresAt.toISOString(),
		staff: result.staff.map(({ email, added }) => ({ email, added })),
	};
}

/** Ends a grant now: every membership and invitation under it goes. */
export async function revokeGrant(organisationId: string, grantId: string, userId: string, now = new Date()): Promise<{ id: string; removed: number }> {
	const m = getMessage();
	const prisma = await db();
	const result = await prisma.$transaction(async (tx) => {
		await lockGrants(tx, organisationId);
		const grant = await grantOf(tx, organisationId, grantId);
		if (!grant) throw new ManagedError(m.MANAGED_GRANT_NOT_FOUND, 404);
		if (grant.revokedAt) throw new ManagedError(m.MANAGED_GRANT_REVOKED, 409);
		await tx.providerGrant.update({ where: { id: grant.id }, data: { revokedAt: now, revokedByUserId: userId } });
		await tx.organisationInvitedUser.deleteMany({ where: { providerGrantId: grant.id } });
		const members = await tx.organisationUser.findMany({ where: { providerGrantId: grant.id }, select: { userId: true } });
		return { grant, members };
	});
	// The grant is already revoked, so the resolver gives these memberships
	// nothing even before they are removed.
	const { removeOrganisationMemberAsSystem } = await import("@/lib/organisation");
	let removed = 0;
	for (const member of result.members) {
		const outcome = await removeOrganisationMemberAsSystem(organisationId, member.userId);
		if (outcome.removed) removed += 1;
	}
	return { id: result.grant.id, removed };
}

export type ProviderAcceptOutcome = "added" | "ended" | "already_member";

/**
 * Turns a provider's invitation into their membership, for the invitation
 * paths in lib/organisation.ts. An invitation whose grant has ended makes
 * nothing; somebody who already belongs is refused and keeps what they have.
 * The callers delete the invitation either way.
 */
export async function acceptProviderInvitation(
	invitation: { organisationId: string; email: string; providerGrantId: string | null },
	userId: string,
	now = new Date()
): Promise<ProviderAcceptOutcome> {
	if (!invitation.providerGrantId) return "ended";
	const prisma = await db();
	const grant = await prisma.providerGrant.findUnique({
		where: { id: invitation.providerGrantId },
		select: { id: true, organisationId: true, providerKey: true, expiresAt: true, revokedAt: true },
	});
	if (!grant || grant.organisationId !== invitation.organisationId || providerGrantEnded(grant, now)) return "ended";
	// The address may have been changed after the invitation: it must still be the provider's.
	const provider = managedProvider(grant.providerKey);
	const { emailBelongsToProvider } = await import("@/lib/managed/providers");
	const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
	if (!provider || !user?.email || !emailBelongsToProvider(provider, user.email.toLowerCase())) return "ended";
	const member = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId: invitation.organisationId, userId } },
		select: { id: true },
	});
	if (member) return "already_member";
	try {
		await prisma.organisationUser.create({
			data: {
				organisationId: invitation.organisationId,
				userId,
				role: PROVIDER_ROLE_KEY,
				roleId: null,
				isCurrent: false,
				providerGrantId: grant.id,
			},
			select: { id: true },
		});
	} catch (err) {
		if ((err as { code?: string } | null)?.code === "P2002") return "already_member";
		throw err;
	}
	await linkProviderMember(invitation.organisationId, userId);
	return "added";
}

export type GrantStaffRow = {
	email: string;
	name: string | null;
	status: "active" | "pending";
	joinedAt: string | null;
	lastAccessAt: string | null;
};

export type GrantRow = {
	id: string;
	providerKey: string;
	providerName: string;
	status: ProviderGrantStatus;
	expiresAt: string;
	createdAt: string;
	revokedAt: string | null;
	staff: GrantStaffRow[];
	/** SHIELD: managed tiers — the tier, the grant's own target overrides, and the targets in force. */
	tier: ManagedTier;
	responseTargetOverrides: Partial<ResponseTargets> | null;
	responseTargets: ResponseTargets;
};

/** The organisation's grants, newest first, with their staff. Revoked ones stay listed for the record. */
export async function listGrants(organisationId: string, now = new Date()): Promise<GrantRow[]> {
	const prisma = await db();
	const grants = await prisma.providerGrant.findMany({
		where: { organisationId },
		orderBy: { createdAt: "desc" },
		take: 50,
		select: {
			id: true,
			providerKey: true,
			expiresAt: true,
			createdAt: true,
			revokedAt: true,
			tier: true,
			responseTargets: true,
			memberships: {
				select: { createdAt: true, accessLastRecordedAt: true, user: { select: { email: true, name: true } } },
				orderBy: { createdAt: "asc" },
			},
			invitations: { select: { email: true }, orderBy: { createdAt: "asc" } },
		},
	});
	return grants.map((grant) => ({
		id: grant.id,
		providerKey: grant.providerKey,
		providerName: managedProvider(grant.providerKey)?.name ?? grant.providerKey,
		status: providerGrantStatus(grant, now),
		expiresAt: grant.expiresAt.toISOString(),
		createdAt: grant.createdAt.toISOString(),
		revokedAt: grant.revokedAt ? grant.revokedAt.toISOString() : null,
		tier: tierOf(grant.tier),
		responseTargetOverrides: (grant.responseTargets as Partial<ResponseTargets> | null) ?? null,
		responseTargets: effectiveTargets(tierOf(grant.tier), grant.responseTargets),
		staff: [
			...grant.memberships.map((member) => ({
				email: member.user.email,
				name: member.user.name,
				status: "active" as const,
				joinedAt: member.createdAt.toISOString(),
				lastAccessAt: member.accessLastRecordedAt ? member.accessLastRecordedAt.toISOString() : null,
			})),
			...grant.invitations.map((invitation) => ({
				email: invitation.email,
				name: null,
				status: "pending" as const,
				joinedAt: null,
				lastAccessAt: null,
			})),
		],
	}));
}
