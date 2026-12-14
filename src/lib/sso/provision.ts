import {
	claimedGroups,
	roleKeyForGroups,
	ssoRoleMap,
	ssoRolesClaim,
	ssoSyncRolesOnLogin,
} from "@/lib/sso/config";
// SHIELD: auditor access.
import { AUDITOR_ROLE_KEY, isFixedAccessRole } from "@/lib/rbac/catalog";

// Admitting somebody the customer's identity provider has authenticated.
//
// Two questions, and they are answered at two different moments because
// NextAuth only persists the person between them.
//
// `decideAdmission` runs in the sign-in callback, where a first-time visitor
// is still just a set of claims — no user row exists yet. That is exactly
// where a refusal belongs: turning somebody away there leaves nothing behind.
//
// `applyMembership` runs once they have been written, from the jwt callback,
// which is the first point that has both a real user id and the raw claims
// the provider sent. It is also the only place the groups are still visible:
// the signIn *event* is handed the mapped profile, which has none.
//
// Authenticating is not being admitted. A provider that authenticates every
// employee is not saying every employee belongs in Shield360.

const db = async () => (await import("@/lib/prisma")).default;

export type Admission = {
	admitted: boolean;
	organisationId?: string;
	/** Why somebody was refused, for the audit log and the sign-in page. */
	reason?: "no_organisation" | "invitation_only";
};

/**
 * The organisation an enterprise deployment admits people into.
 *
 * A deployment the customer runs themselves has one organisation — theirs —
 * so somebody their provider authenticates belongs to it. With more than one,
 * nobody is admitted automatically: guessing which customer a person belongs
 * to is exactly the mistake that leaks data between them.
 */
async function soleOrganisation(): Promise<{ id: string; memberProvisioning: string } | null> {
	const prisma = await db();
	const organisations = await prisma.organisation.findMany({
		select: { id: true, memberProvisioning: true },
		take: 2,
	});
	return organisations.length === 1 ? organisations[0] : null;
}

/** The membership somebody already has, looked up by email before they exist. */
async function membershipByEmail(email: string) {
	const prisma = await db();
	const user = await prisma.user.findUnique({
		where: { email: email.toLowerCase().trim() },
		select: { id: true },
	});
	if (!user) return null;
	return prisma.organisationUser.findFirst({
		where: { userId: user.id },
		select: { organisationId: true },
	});
}

/**
 * Whether somebody their provider has authenticated may be here at all.
 *
 * Called before the user row is written, so a refusal creates nothing.
 */
export async function decideAdmission(email?: string | null): Promise<Admission> {
	// Without an email there is nobody to match against a membership, and
	// nothing an administrator could have invited.
	if (!email) return { admitted: false, reason: "no_organisation" };

	const existing = await membershipByEmail(email);
	if (existing) return { admitted: true, organisationId: existing.organisationId };

	const organisation = await soleOrganisation();
	if (!organisation) return { admitted: false, reason: "no_organisation" };

	// A newcomer is admitted only where the organisation has said that being
	// signed in by the provider is enough.
	if (organisation.memberProvisioning !== "automatic") {
		return { admitted: false, organisationId: organisation.id, reason: "invitation_only" };
	}
	return { admitted: true, organisationId: organisation.id };
}

/**
 * Makes an admitted person a member, with the role their groups map to.
 *
 * Called once they have been written. Existing members keep their membership;
 * their role is re-applied from the mapping when the deployment is set to
 * follow the provider.
 */
export async function applyMembership(
	userId: string,
	claims: Record<string, unknown>
): Promise<{ organisationId?: string; roleKey?: string }> {
	const prisma = await db();

	const existing = await prisma.organisationUser.findFirst({
		where: { userId },
		select: { organisationId: true, roleId: true },
	});
	const organisation = existing
		? await prisma.organisation.findUnique({
				where: { id: existing.organisationId },
				select: { id: true, memberProvisioning: true },
			})
		: await soleOrganisation();

	// Nothing to attach them to. `decideAdmission` has already refused this
	// case; reaching it here means the organisations changed mid-sign-in.
	if (!organisation) return {};

	const { roleKey, roleId } = await roleFor(organisation.id, claims);

	if (!existing) {
		// SHIELD: plans — no seat left on the hosted plan: not admitted (no-op elsewhere).
		const { checkPlanLimit } = await import("@/lib/billing/limits");
		if (await checkPlanLimit(organisation.id, "seats")) return {};
		await prisma.organisationUser.create({
			data: { organisationId: organisation.id, userId, role: "member", roleId, isCurrent: true },
		});
		return { organisationId: organisation.id, roleKey };
	}

	// An existing member's role follows the provider only when asked to: an
	// organisation that assigns roles here should not have them overwritten by
	// a group membership somewhere else.
	if (ssoSyncRolesOnLogin() && roleId && roleId !== existing.roleId) {
		await prisma.organisationUser.updateMany({
			where: { userId, organisationId: organisation.id },
			data: { roleId },
		});
	}
	return { organisationId: organisation.id, roleKey };
}

async function roleFor(
	organisationId: string,
	claims: Record<string, unknown>
): Promise<{ roleKey?: string; roleId: string | null }> {
	return roleForGroups(organisationId, claimedGroups(claims, ssoRolesClaim()), ssoRoleMap());
}

/**
 * SHIELD: SAML and SCIM — the role a person's groups map to in an
 * organisation, under the given mapping, falling back to the organisation's
 * default role. Shared by OIDC, SAML and SCIM so all three refuse the same
 * things (the Auditor role, a role that no longer exists).
 */
export async function roleForGroups(
	organisationId: string,
	groups: string[],
	roleMap: Record<string, string>
): Promise<{ roleKey?: string; roleId: string | null }> {
	const prisma = await db();
	const mapped = roleKeyForGroups(groups, roleMap);

	if (mapped) {
		const role = await prisma.role.findFirst({
			where: { key: mapped, OR: [{ organisationId }, { isSystem: true }] },
			// An organisation's own role of that key wins over the system one.
			orderBy: { isSystem: "asc" },
		});
		// SHIELD: auditor access — the system Auditor role is only ever given by
		// an auditor invitation, with an environment and an expiry; a group
		// mapping to it falls through to the default like a missing role.
		// SHIELD: managed services — so is the provider role, only by a grant.
		if (role && role.isSystem && isFixedAccessRole(role.key)) {
			console.error(`SSO role mapping names the ${role.key === AUDITOR_ROLE_KEY ? "Auditor" : "provider"} role, which is only given by its own invitation.`);
		} else if (role) {
			return { roleKey: role.key, roleId: role.id };
		} else {
			// A mapping naming a role that no longer exists falls through to the
			// default rather than granting whatever happens to be first.
			console.error(`SSO role mapping names "${mapped}", which no role matches.`);
		}
	}

	const { defaultRoleFor } = await import("@/lib/rbac/roles");
	const roleId = await defaultRoleFor(organisationId);
	if (!roleId) return { roleId: null };
	const role = await prisma.role.findUnique({ where: { id: roleId }, select: { key: true } });
	return { roleKey: role?.key, roleId };
}
