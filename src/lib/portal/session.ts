import prisma from "@/lib/prisma";
import { hashPortalToken, isPortalTokenShape, newPortalToken, tokenMatches } from "@/lib/portal/tokens";
import type { PortalRole } from "@/lib/portal/types";

// SHIELD: customer portal — the portal's own session. Not NextAuth: the SaaS
// session is never read by the portal and the portal session is never read
// by the SaaS.
//
// The cookie (shield360_portal) is HttpOnly, Secure, SameSite=Lax and has no
// Domain attribute, so the browser sends it to the portal host alone. It holds
// a random token; PortalSession stores only its SHA-256. A session lasts 12
// hours from its last use (sliding), never more than 7 days in all, and ends
// at once when it is revoked (sign-out, password reset, the person disabled,
// the customer suspended). Signing in always starts a new session.

export const PORTAL_COOKIE = "shield360_portal";
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
export const SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000;
/** How often a session's expiry is pushed forward: not on every request. */
const TOUCH_EVERY_MS = 5 * 60 * 1000;

export type PortalPrincipal = {
	sessionId: string;
	user: { id: string; email: string; name: string | null; role: PortalRole };
	customer: { id: string; name: string; slug: string };
};

export function sessionCookie(token: string): string {
	return `${PORTAL_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function clearedSessionCookie(): string {
	return `${PORTAL_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

/** The portal token in a Cookie header, or null. */
export function portalTokenFromCookieHeader(header: string | null | undefined): string | null {
	if (!header) return null;
	for (const part of header.split(";")) {
		const index = part.indexOf("=");
		if (index < 0) continue;
		if (part.slice(0, index).trim() !== PORTAL_COOKIE) continue;
		const value = part.slice(index + 1).trim();
		return isPortalTokenShape(value) ? value : null;
	}
	return null;
}

export type SessionMeta = { ip?: string | null; userAgent?: string | null };

/** Starts a session for `userId` and answers its token (for the cookie only). */
export async function createPortalSession(userId: string, meta: SessionMeta = {}, now = new Date()): Promise<string> {
	const token = newPortalToken();
	await prisma.portalSession.create({
		data: {
			tokenHash: hashPortalToken(token),
			userId,
			expiresAt: new Date(now.getTime() + SESSION_IDLE_MS),
			lastSeenAt: now,
			ip: meta.ip?.slice(0, 64) || null,
			userAgent: meta.userAgent?.slice(0, 256) || null,
		},
	});
	return token;
}

/** The person and customer behind a session token, or null when it is not a live session. */
export async function resolvePortalSession(token: string | null | undefined, now = new Date()): Promise<PortalPrincipal | null> {
	if (!isPortalTokenShape(token)) return null;
	const tokenHash = hashPortalToken(token);
	const row = await prisma.portalSession.findUnique({
		where: { tokenHash },
		include: { user: { include: { customer: true } } },
	});
	if (!row || !tokenMatches(token, row.tokenHash)) return null;
	const at = now.getTime();
	if (row.revokedAt || row.expiresAt.getTime() <= at || row.createdAt.getTime() + SESSION_MAX_MS <= at) return null;
	const { user } = row;
	if (!user || user.status !== "active" || !user.customer || user.customer.status !== "active") return null;
	if (at - row.lastSeenAt.getTime() >= TOUCH_EVERY_MS) {
		await prisma.portalSession
			.updateMany({
				where: { id: row.id, revokedAt: null },
				data: { lastSeenAt: now, expiresAt: new Date(Math.min(at + SESSION_IDLE_MS, row.createdAt.getTime() + SESSION_MAX_MS)) },
			})
			.catch(() => undefined);
	}
	return {
		sessionId: row.id,
		user: { id: user.id, email: user.email, name: user.name, role: user.role === "owner" ? "owner" : "member" },
		customer: { id: user.customer.id, name: user.customer.name, slug: user.customer.slug },
	};
}

/** Ends the session a token names. Unknown tokens are ignored. */
export async function revokePortalSession(token: string | null | undefined, now = new Date()): Promise<void> {
	if (!isPortalTokenShape(token)) return;
	await prisma.portalSession.updateMany({ where: { tokenHash: hashPortalToken(token), revokedAt: null }, data: { revokedAt: now } });
}

/** Ends every session a person has: password reset, disabled, removed. */
export async function revokeUserSessions(userId: string, now = new Date()): Promise<void> {
	await prisma.portalSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
}

/** Ends every session of every person at a customer: suspended. */
export async function revokeCustomerSessions(customerId: string, now = new Date()): Promise<void> {
	await prisma.portalSession.updateMany({ where: { user: { customerId }, revokedAt: null }, data: { revokedAt: now } });
}
