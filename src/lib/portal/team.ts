import type { PortalUser } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { createLoginToken } from "@/lib/portal/auth";
import { emailOf } from "@/lib/portal/http";
import { portalTokenLink, renderLinkEmail, sendPortalEmail } from "@/lib/portal/mail";
import { revokeUserSessions } from "@/lib/portal/session";
import { PORTAL_ROLES, type PortalRole, type PortalUserView } from "@/lib/portal/types";

// SHIELD: customer portal — a customer's people. Owners manage them in the
// portal (Team); super admins invite a customer's first owner. Every query is
// scoped by the customer id the caller was admitted for.

export const MAX_NAME = 120;

export function portalUserView(row: PortalUser): PortalUserView {
	return {
		id: row.id,
		email: row.email,
		name: row.name,
		role: row.role === "owner" ? "owner" : "member",
		status: row.status === "active" ? "active" : row.status === "disabled" ? "disabled" : "invited",
		lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
	};
}

export async function listCustomerUsers(customerId: string): Promise<PortalUserView[]> {
	const rows = await prisma.portalUser.findMany({ where: { customerId }, orderBy: { createdAt: "asc" }, take: 500 });
	return rows.map(portalUserView);
}

export type InviteInput = { email: string; name: string | null; role: PortalRole };

export function parseInvite(body: Record<string, unknown>): [string, null] | [null, InviteInput] {
	const m = getMessage();
	const email = emailOf(body.email);
	if (!email) return [m.PORTAL_TEAM_INVALID_EMAIL, null];
	let name: string | null = null;
	if (body.name !== undefined && body.name !== null && body.name !== "") {
		if (typeof body.name !== "string" || body.name.trim().length > MAX_NAME) return [m.PORTAL_TEAM_INVALID_NAME, null];
		name = body.name.trim() || null;
	}
	const role = body.role === undefined ? "member" : body.role;
	if (typeof role !== "string" || !(PORTAL_ROLES as readonly string[]).includes(role)) return [m.PORTAL_TEAM_INVALID_ROLE, null];
	return [null, { email, name, role: role as PortalRole }];
}

export type InviteOutcome =
	| { ok: true; user: PortalUserView; emailed: boolean; link: string | null }
	| { ok: false; reason: "already_member" | "unavailable" };

/**
 * Invites a person to a customer: a new invited account, or a fresh invite
 * for someone already invited there. An address with an account at another
 * customer cannot be invited (one portal account per address). The link is
 * answered so a super admin can pass it on when email is not set up; the
 * portal's own route never returns it.
 */
export async function invitePortalUser(
	customer: { id: string; name: string },
	input: InviteInput,
	inviterName: string | null,
	ip: string | null
): Promise<InviteOutcome> {
	const existing = await prisma.portalUser.findUnique({ where: { email: input.email } });
	if (existing && existing.customerId !== customer.id) return { ok: false, reason: "unavailable" };
	if (existing && existing.status !== "invited") return { ok: false, reason: "already_member" };
	const user = existing
		? await prisma.portalUser.update({ where: { id: existing.id }, data: { role: input.role, ...(input.name ? { name: input.name } : {}) } })
		: await prisma.portalUser.create({ data: { customerId: customer.id, email: input.email, name: input.name, role: input.role, status: "invited" } });
	// Earlier invites stop working: only the newest link is good.
	await prisma.portalLoginToken.updateMany({ where: { userId: user.id, purpose: "invite", usedAt: null }, data: { usedAt: new Date() } });
	const token = await createLoginToken(user.id, "invite", ip);
	const link = portalTokenLink("invite", token);
	const emailed = link ? await sendPortalEmail([user.email], renderLinkEmail("invite", link, customer.name, inviterName)) : false;
	return { ok: true, user: portalUserView(user), emailed, link };
}

export type UserUpdate = { role?: PortalRole; status?: "active" | "disabled" };

export function parseUserUpdate(body: Record<string, unknown>): [string, null] | [null, UserUpdate] {
	const m = getMessage();
	const update: UserUpdate = {};
	if (body.role !== undefined) {
		if (typeof body.role !== "string" || !(PORTAL_ROLES as readonly string[]).includes(body.role)) return [m.PORTAL_TEAM_INVALID_ROLE, null];
		update.role = body.role as PortalRole;
	}
	if (body.status !== undefined) {
		if (body.status !== "active" && body.status !== "disabled") return [m.PORTAL_TEAM_INVALID_STATUS, null];
		update.status = body.status;
	}
	if (!Object.keys(update).length) return [m.PORTAL_INVALID_JSON, null];
	return [null, update];
}

export type UpdateOutcome = { ok: true; user: PortalUserView } | { ok: false; reason: "not_found" | "self" | "last_owner" };

/** Changes a person's role or disables/enables them. Never the caller themself; never the last active owner. */
export async function updatePortalUser(customerId: string, id: string, update: UserUpdate, actingUserId: string | null): Promise<UpdateOutcome> {
	const user = await prisma.portalUser.findFirst({ where: { id, customerId } });
	if (!user) return { ok: false, reason: "not_found" };
	if (actingUserId && user.id === actingUserId) return { ok: false, reason: "self" };
	const losesOwner = user.role === "owner" && user.status === "active" && (update.role === "member" || update.status === "disabled");
	if (losesOwner) {
		const owners = await prisma.portalUser.count({ where: { customerId, role: "owner", status: "active" } });
		if (owners <= 1) return { ok: false, reason: "last_owner" };
	}
	const data: Partial<Pick<PortalUser, "role" | "status">> = {};
	if (update.role) data.role = update.role;
	if (update.status === "disabled") data.status = "disabled";
	// Enabling an invited person is accepting their invite: they still have to.
	if (update.status === "active" && user.status === "disabled") data.status = user.passwordHash || user.lastLoginAt ? "active" : "invited";
	const updated = await prisma.portalUser.update({ where: { id: user.id }, data });
	if (update.status === "disabled") await revokeUserSessions(user.id);
	return { ok: true, user: portalUserView(updated) };
}
