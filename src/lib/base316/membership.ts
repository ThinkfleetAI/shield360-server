import prisma from "@/lib/prisma";
import { writeAuditEvent } from "@/lib/audit/record";
import { usesBase316 } from "@/lib/base316/config";
import {
	addOrganizationMember,
	createOrganization,
	customerByExternalId,
	getUser,
	linkCustomerToTenant,
	organizationByExternalId,
} from "@/lib/base316/api";
import { invalidatePlanCache } from "@/lib/base316/plan-record";
import type { Base316Event } from "@/lib/base316/webhooks";
import type { WebhookOutcome } from "@/lib/base316/webhook-events";

// Base316 team membership, mirrored into Shield360's OrganisationUser.
//
// The Team settings page is Base316's <TeamMembers />, so invitations and
// removals happen in Base316. It tells us through two webhook events
// (payloads from Base316's runtime-users and runtime-invitations code):
//
//   organization.member_added    { membershipId, organizationId, userId, role?, viaInvitation? }
//   organization.member_removed  { organizationId, userId }
//
// Both name Base316's own tenant and user ids. The tenant is mapped through
// organisation_plans.base316OrganizationId, which is set when the tenant is
// created for the organisation (its externalId is our organisation id). The
// user is looked up in Base316 for an email address, which is how Shield360
// matches people (app/auth.ts).
//
// Base316 offers no server-side member list to reconcile against (only the
// signed-in member's own view), so the webhook is the sync. A missed delivery
// is retried by Base316 for about three hours.

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Optional: the Base316 role an organisation's creator is given in its tenant, so they can manage the team. */
const adminRoleId = () => {
	const value = process.env.BASE316_TEAM_ADMIN_ROLE_ID?.trim();
	return value && ID.test(value) ? value : undefined;
};

/**
 * Give an organisation its Base316 tenant, make the creator a member, and
 * point the billing account at it. Never throws; returns the tenant id or null.
 */
export async function linkBase316Tenant(input: {
	organisationId: string;
	name: string;
	creatorBase316UserId?: string | null;
}): Promise<string | null> {
	if (!usesBase316()) return null;
	try {
		const tenant =
			(await organizationByExternalId(input.organisationId)) ??
			(await createOrganization({ name: input.name.slice(0, 120), externalId: input.organisationId }));

		await prisma.organisationPlan.updateMany({
			where: { organisationId: input.organisationId },
			data: { base316OrganizationId: tenant.id },
		});
		invalidatePlanCache(input.organisationId);

		if (input.creatorBase316UserId && ID.test(input.creatorBase316UserId)) {
			await addOrganizationMember(tenant.id, input.creatorBase316UserId, adminRoleId());
		}

		const customer = await customerByExternalId(input.organisationId);
		if (customer && !customer.runtimeOrganizationId) {
			await linkCustomerToTenant(customer.id, input.organisationId);
		}
		return tenant.id;
	} catch (error) {
		console.error(
			`Base316 tenant for organization ${input.organisationId} was not linked: ${
				error instanceof Error ? error.message : String(error)
			}`
		);
		return null;
	}
}

/** The organisation's tenant id, linking one when missing (for organisations older than this). */
export async function base316OrganizationIdFor(
	organisationId: string,
	viewer?: { base316UserId?: string | null }
): Promise<string | null> {
	const record = await prisma.organisationPlan.findUnique({
		where: { organisationId },
		select: { base316OrganizationId: true },
	});
	if (record?.base316OrganizationId) return record.base316OrganizationId;
	const organisation = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { name: true } });
	if (!organisation) return null;
	if (!record) {
		const { createPlanRecord } = await import("@/lib/base316/plan-record");
		await createPlanRecord(organisationId).catch(() => undefined);
	}
	return linkBase316Tenant({
		organisationId,
		name: organisation.name,
		creatorBase316UserId: viewer?.base316UserId ?? null,
	});
}

async function organisationForTenant(tenantId: string | null): Promise<string | null> {
	if (!tenantId) return null;
	const record = await prisma.organisationPlan.findUnique({
		where: { base316OrganizationId: tenantId },
		select: { organisationId: true },
	});
	return record?.organisationId ?? null;
}

async function emailForBase316User(userId: string): Promise<string | null> {
	const user = await getUser(userId);
	const email = user?.email?.trim().toLowerCase();
	return email && EMAIL.test(email) ? email : null;
}

async function audit(organisationId: string, action: string, outcome: "success" | "denied", event: Base316Event, metadata: Record<string, unknown> = {}) {
	await writeAuditEvent(
		{
			category: "change",
			action,
			outcome,
			targetType: "organisation",
			targetId: organisationId,
			metadata: { source: "base316", eventType: event.type, eventId: typeof event.id === "string" ? event.id : undefined, ...metadata },
		},
		{ actorType: "system", organisationId }
	);
}

const field = (event: Base316Event, key: string) => {
	const value = event.data?.[key];
	return typeof value === "string" && ID.test(value) ? value : null;
};

export async function handleMemberAdded(event: Base316Event): Promise<WebhookOutcome> {
	const organisationId = await organisationForTenant(field(event, "organizationId"));
	const base316UserId = field(event, "userId");
	if (!organisationId || !base316UserId) return { status: 200, action: "no-organisation" };

	const email = await emailForBase316User(base316UserId);
	if (!email) return { status: 200, action: "no-email", organisationId };

	const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
	if (user) {
		const member = await prisma.organisationUser.findUnique({
			where: { organisationId_userId: { organisationId, userId: user.id } },
			select: { id: true },
		});
		// Also how a role change arrives (member_added is an upsert there).
		// SHIELD: workspaces — Base316 decides the member's role on the SaaS (role-assignment.ts).
		if (member) {
			const { applyBase316Role, base316RoleKey } = await import("@/lib/base316/role-assignment");
			const roleKey = base316RoleKey(event.data?.role);
			const synced = await applyBase316Role(organisationId, user.id, roleKey);
			if (synced.result === "changed") await audit(organisationId, "organisation.member.role", "success", event, { userId: user.id, roleKey: synced.roleKey });
			else if (roleKey && synced.result !== "unchanged") await audit(organisationId, "organisation.member.role", "denied", event, { userId: user.id, roleKey, reason: synced.result });
			return { status: 200, action: synced.result === "changed" ? "role-changed" : "already-member", organisationId };
		}
	}

	// SHIELD: workspaces — the role Base316 names, ahead of the invitation's.
	const { base316RoleKey, roleForBase316Key } = await import("@/lib/base316/role-assignment");
	const named = await roleForBase316Key(organisationId, base316RoleKey(event.data?.role));

	const invited = await prisma.organisationInvitedUser.findUnique({
		where: { organisationId_email: { organisationId, email } },
		select: { id: true, roleId: true },
	});
	// An outstanding invitation already holds the seat.
	const { checkPlanLimit } = await import("@/lib/billing/limits");
	const overSeats = await checkPlanLimit(organisationId, "seats", invited ? 0 : 1);
	if (overSeats) {
		await audit(organisationId, "organisation.member.sync", "denied", event, { reason: "seats", allowed: overSeats.allowed });
		return { status: 200, action: "over-seats", organisationId };
	}

	if (user) {
		const { addOrganisationMemberAsSystem } = await import("@/lib/organisation");
		await addOrganisationMemberAsSystem(organisationId, user.id, named?.id ?? invited?.roleId);
		if (invited) await prisma.organisationInvitedUser.delete({ where: { id: invited.id } }).catch(() => undefined);
		await audit(organisationId, "organisation.member.add", "success", event, { userId: user.id, ...(named ? { roleKey: named.key } : {}) });
		return { status: 200, action: "member-added", organisationId };
	}

	// Not signed in to Shield360 yet: an invitation, which becomes the
	// membership on their first sign-in (moveInvitationsToMembership).
	if (!invited) {
		const organisation = await prisma.organisation.findUnique({
			where: { id: organisationId },
			select: { createdByUserId: true },
		});
		if (!organisation) return { status: 200, action: "no-organisation" };
		await prisma.organisationInvitedUser.create({
			data: { organisationId, email, invitedByUserId: organisation.createdByUserId, ...(named ? { roleId: named.id } : {}) },
		});
	}
	await audit(organisationId, "organisation.member.invite", "success", event);
	return { status: 200, action: "invited", organisationId };
}

export async function handleMemberRemoved(event: Base316Event): Promise<WebhookOutcome> {
	const organisationId = await organisationForTenant(field(event, "organizationId"));
	const base316UserId = field(event, "userId");
	if (!organisationId || !base316UserId) return { status: 200, action: "no-organisation" };

	const email = await emailForBase316User(base316UserId);
	if (!email) return { status: 200, action: "no-email", organisationId };

	await prisma.organisationInvitedUser.deleteMany({ where: { organisationId, email } });
	const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
	if (!user) return { status: 200, action: "invitation-removed", organisationId };

	const { removeOrganisationMemberAsSystem } = await import("@/lib/organisation");
	const result = await removeOrganisationMemberAsSystem(organisationId, user.id);
	if (result.removed) await audit(organisationId, "organisation.member.remove", "success", event, { userId: user.id });
	return { status: 200, action: result.reason, organisationId };
}

/**
 * SHIELD: invitations with a role — somebody removed from an organisation in
 * Shield360 leaves its Base316 tenant too. Otherwise onboarding's self-sync
 * (membership-sync.ts) would find them still in the team and add them back.
 * Best effort and never throws; a failure is logged with the organisation only.
 */
export async function removeFromBase316Tenant(organisationId: string, email: string): Promise<boolean> {
	if (!usesBase316()) return false;
	const address = email.trim().toLowerCase();
	if (!EMAIL.test(address)) return false;
	try {
		const plan = await prisma.organisationPlan.findUnique({ where: { organisationId }, select: { base316OrganizationId: true } });
		const tenantId = plan?.base316OrganizationId;
		if (!tenantId || !ID.test(tenantId)) return false;
		const { base316Request, segment } = await import("@/lib/base316/api");
		const page = await base316Request<{ data?: { id: string; email: string | null }[] }>("/v1/users", { query: { query: address, limit: "10" } });
		const found = (page?.data || []).find((u) => u.email?.trim().toLowerCase() === address);
		if (!found || !ID.test(found.id)) return false;
		await base316Request(`/v1/organizations/${segment(tenantId)}/members/${segment(found.id)}`, { method: "DELETE" });
		return true;
	} catch (error) {
		const status = error && typeof error === "object" && "status" in error ? (error as { status: number }).status : undefined;
		// Not a member there already: nothing to do.
		if (status === 404) return false;
		console.error(`Base316 membership for organization ${organisationId} was not removed: ${error instanceof Error ? error.message : String(error)}`);
		return false;
	}
}
