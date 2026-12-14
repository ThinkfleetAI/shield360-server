// SHIELD: internal audits and management reviews — the people they name by
// user id: the lead auditor and the attendees must be members of the
// environment's organisation.

import prisma from "@/lib/prisma";
import { textNames } from "@/lib/platform/governance/inventory/records";

/** The organisation a database config (environment) belongs to. */
export async function organisationOfTenant(tenantId: string): Promise<string | null> {
	const row = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } });
	return row?.project?.organisationId ?? null;
}

/** Whether every user id is a member of the environment's organisation. */
export async function allMembers(tenantId: string, userIds: string[]): Promise<boolean> {
	const ids = Array.from(new Set(userIds));
	if (!ids.length) return true;
	const organisationId = await organisationOfTenant(tenantId);
	if (!organisationId) return false;
	const rows = await prisma.organisationUser.findMany({ where: { organisationId, userId: { in: ids } }, select: { userId: true } });
	return new Set(rows.map((r) => r.userId)).size === ids.length;
}

/** The organisation's members, for the forms: id and a display name. Never shown to a role that cannot change anything. */
export async function organisationMembers(tenantId: string): Promise<{ id: string; name: string }[]> {
	const organisationId = await organisationOfTenant(tenantId);
	if (!organisationId) return [];
	const rows = await prisma.organisationUser.findMany({
		where: { organisationId },
		select: { userId: true, user: { select: { name: true, email: true } } },
		take: 1000,
	});
	return rows.map((r) => ({ id: r.userId, name: r.user?.name || r.user?.email || r.userId })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether a piece of free text names the lead auditor: their user's name or
 * email, or the name typed for them. Matched as whole words, case-insensitive,
 * as the person export matches (inventory/records.ts).
 */
export async function leadAuditorMatcher(userId: string | null, name: string): Promise<(text: string) => boolean> {
	const identities: string[] = [];
	if (name.trim()) identities.push(name.trim());
	if (userId) {
		const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
		if (user?.name) identities.push(user.name);
		if (user?.email) identities.push(user.email);
	}
	const usable = Array.from(new Set(identities.map((v) => v.trim()).filter((v) => v.length >= 3)));
	return (text: string) => !!usable.length && textNames(text, usable);
}
