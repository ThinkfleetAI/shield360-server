import prisma from "@/lib/prisma";
import { AUDITOR_ROLE_KEY, PROVIDER_ROLE_KEY, isFixedAccessRole } from "@/lib/rbac/catalog";

// SHIELD: workspaces — on the hosted SaaS, Base316 decides which role a
// member holds (owner, 2026-11-13). What each role allows, and which
// workspaces it opens, is still Shield360's (lib/rbac/catalog.ts, the
// organisation's own roles). Base316 names the role by key; the
// organisation's own role of that key wins over the system one.
//
// Applied when Base316 says so: organization.member_added carries
// `role: { id, key }` and fires again whenever a member's role changes there;
// and when someone joins through onboarding's self-sync. Never on every
// sign-in, so a role changed on Shield360's Team page is not undone until
// Base316 next changes it.
//
// Ownership is Shield360's alone: Base316 can neither make someone the
// owner nor change the owner's role. The Auditor and provider roles are only
// ever given by their own invitations, so a key naming them is ignored, and
// so is any member holding one.

const ROLE_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const OWNER_ROLE_KEY = "owner";

/** A role key from Base316's payload (`role: { key }` or a bare key), or null. */
export function base316RoleKey(value: unknown): string | null {
	const raw = value && typeof value === "object" ? (value as { key?: unknown }).key : value;
	if (typeof raw !== "string") return null;
	const key = raw.trim().toLowerCase();
	return ROLE_KEY.test(key) ? key : null;
}

/** The Shield360 role a Base316 key names in an organisation; null for none, the owner, or a fixed-access role. */
export async function roleForBase316Key(organisationId: string, key: string | null): Promise<{ id: string; key: string; legacy: "admin" | "member" } | null> {
	if (!key || key === OWNER_ROLE_KEY || isFixedAccessRole(key)) return null;
	const role = await prisma.role.findFirst({
		where: { key, OR: [{ organisationId }, { isSystem: true }] },
		// The organisation's own role of that key wins over the system one.
		orderBy: { isSystem: "asc" },
		select: { id: true, key: true, isSystem: true },
	});
	if (!role || (role.isSystem && isFixedAccessRole(role.key))) return null;
	return { id: role.id, key: role.key, legacy: role.isSystem && role.key === "admin" ? "admin" : "member" };
}

export type RoleSyncResult = "changed" | "unchanged" | "kept" | "no-role";

/**
 * Give an existing member the role Base316 names. "kept" when their
 * membership is not Base316's to change (the owner, an Auditor, a provider's
 * staff); "no-role" when the key names no usable role here.
 */
export async function applyBase316Role(organisationId: string, userId: string, key: string | null): Promise<{ result: RoleSyncResult; roleKey?: string }> {
	const membership = await prisma.organisationUser.findUnique({
		where: { organisationId_userId: { organisationId, userId } },
		select: { id: true, role: true, roleId: true },
	});
	if (!membership) return { result: "no-role" };
	if ([OWNER_ROLE_KEY, AUDITOR_ROLE_KEY, PROVIDER_ROLE_KEY].includes(membership.role)) return { result: "kept" };
	const role = await roleForBase316Key(organisationId, key);
	if (!role) return { result: "no-role" };
	if (membership.roleId === role.id) return { result: "unchanged", roleKey: role.key };
	// The old role name follows, as assignRole keeps it (organisation management still reads it).
	await prisma.organisationUser.update({ where: { id: membership.id }, data: { roleId: role.id, role: role.legacy } });
	return { result: "changed", roleKey: role.key };
}
