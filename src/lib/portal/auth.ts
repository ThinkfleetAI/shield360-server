import { compare, genSaltSync, hashSync } from "bcrypt-ts";
import prisma from "@/lib/prisma";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { portalTokenLink, renderLinkEmail, sendPortalEmail, type LinkPurpose } from "@/lib/portal/mail";
import { emailKey, hashPortalToken, isPortalTokenShape, newPortalToken, tokenMatches } from "@/lib/portal/tokens";
import { ssoBlocksLocalSignIn } from "@/lib/portal/sso/enforcement";

// SHIELD: customer portal — signing in: password, emailed sign-in links,
// invitations and password resets.
//
// - The answer never says whether an email address has an account: an unknown
//   address, a wrong password, a disabled person and a locked account all get
//   the same refusal, after the same bcrypt work; link requests always "sent".
// - Ten wrong passwords lock the account for 15 minutes.
// - Attempts are rate limited per address and per client IP (Redis across
//   pods, lib/ratelimit/limiter.ts).
// - Emailed tokens are random, stored as SHA-256, compared in constant time,
//   single-use (the first redemption wins atomically) and short-lived.

export const LOCK_AFTER_FAILURES = 10;
export const LOCK_MS = 15 * 60 * 1000;
export const MIN_PASSWORD = 12;
/** bcrypt reads 72 bytes; a longer password would be silently cut. */
export const MAX_PASSWORD_BYTES = 72;

export const TOKEN_TTL_MS: Record<LinkPurpose, number> = {
	magic_link: 15 * 60 * 1000,
	invite: 7 * 24 * 60 * 60 * 1000,
	password_reset: 60 * 60 * 1000,
};

const WINDOW_MS = 15 * 60 * 1000;
const LIMITS = {
	login: { email: 20, ip: 100 },
	link: { email: 5, ip: 30 },
	redeem: { email: 30, ip: 60 },
	// "Request access" on the public sign-in page.
	request: { email: 3, ip: 10 },
} as const;

export type LimitKind = keyof typeof LIMITS;

/** Whether this attempt is within the limits for its address and IP. */
export async function withinPortalLimits(kind: LimitKind, email: string | null, ip: string | null): Promise<boolean> {
	const limiter = getLimiter();
	const checks: Promise<{ allowed: boolean }>[] = [];
	if (email) checks.push(limiter.consume(`portal:${kind}:e:${emailKey(email)}`, LIMITS[kind].email, WINDOW_MS));
	checks.push(limiter.consume(`portal:${kind}:ip:${ip || "unknown"}`, LIMITS[kind].ip, WINDOW_MS));
	const results = await Promise.all(checks);
	return results.every((result) => result.allowed);
}

export function passwordProblem(password: unknown): "missing" | "short" | "long" | null {
	if (typeof password !== "string" || !password) return "missing";
	if (password.length < MIN_PASSWORD) return "short";
	if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) return "long";
	return null;
}

export const hashPassword = (password: string) => hashSync(password, genSaltSync(10));

let dummyHash: string | null = null;
/** A hash to compare against when there is no account, so both paths cost the same. */
function timingHash(): string {
	if (!dummyHash) dummyHash = hashSync(newPortalToken(), genSaltSync(10));
	return dummyHash;
}

export type SignInOutcome =
	| { ok: true; userId: string; customerId: string; email: string }
	| { ok: false; reason: "invalid" | "rate_limited" | "sso_required"; userId?: string; customerId?: string; locked?: boolean };

/** Email + password. The refusal is the same whatever went wrong. */
export async function passwordSignIn(email: string, password: string, ip: string | null, now = new Date()): Promise<SignInOutcome> {
	if (!(await withinPortalLimits("login", email, ip))) return { ok: false, reason: "rate_limited" };
	const user = await prisma.portalUser.findUnique({ where: { email }, include: { customer: true } });
	const usable =
		user &&
		user.passwordHash &&
		user.status === "active" &&
		user.customer?.status === "active" &&
		!(user.lockedUntil && user.lockedUntil.getTime() > now.getTime());
	const matches = await compare(password, usable && user?.passwordHash ? user.passwordHash : timingHash()).catch(() => false);
	if (!user) return { ok: false, reason: "invalid" };
	if (usable && matches) {
		// SHIELD: portal SSO — an enforcing customer's people use their identity
		// provider. Said only to somebody who knew the password.
		if (await ssoBlocksLocalSignIn(user.customerId, user.id)) return { ok: false, reason: "sso_required", userId: user.id, customerId: user.customerId };
		await prisma.portalUser.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: now } });
		return { ok: true, userId: user.id, customerId: user.customerId, email: user.email };
	}
	// A wrong password for a real, unlocked account counts toward the lock.
	if (user.status === "active" && !(user.lockedUntil && user.lockedUntil.getTime() > now.getTime())) {
		const updated = await prisma.portalUser.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 } } });
		if (updated.failedLogins >= LOCK_AFTER_FAILURES) {
			await prisma.portalUser.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: new Date(now.getTime() + LOCK_MS) } });
			return { ok: false, reason: "invalid", userId: user.id, customerId: user.customerId, locked: true };
		}
	}
	return { ok: false, reason: "invalid", userId: user.id, customerId: user.customerId };
}

/** Creates a single-use token for `userId`; answers the raw token (for the emailed link only). */
export async function createLoginToken(userId: string, purpose: LinkPurpose, ip: string | null, now = new Date()): Promise<string> {
	const token = newPortalToken();
	await prisma.portalLoginToken.create({
		data: {
			tokenHash: hashPortalToken(token),
			userId,
			purpose,
			expiresAt: new Date(now.getTime() + TOKEN_TTL_MS[purpose]),
			createdIp: ip?.slice(0, 64) || null,
		},
	});
	return token;
}

/**
 * Emails a sign-in link (magic_link) or a reset link (password_reset) when
 * the address belongs to an active person at an active customer. Answers
 * nothing about whether it did: the route says "sent" either way.
 */
export async function requestEmailLink(purpose: "magic_link" | "password_reset", email: string, ip: string | null): Promise<void> {
	if (!(await withinPortalLimits("link", email, ip))) return;
	const user = await prisma.portalUser.findUnique({ where: { email }, include: { customer: true } });
	if (!user || user.status !== "active" || user.customer?.status !== "active") return;
	// SHIELD: portal SSO — no sign-in or reset link while SSO is enforced (break-glass excepted).
	if (await ssoBlocksLocalSignIn(user.customerId, user.id)) return;
	const token = await createLoginToken(user.id, purpose, ip);
	const link = portalTokenLink(purpose, token);
	if (!link) return;
	await sendPortalEmail([user.email], renderLinkEmail(purpose, link, user.customer.name));
}

export type RedeemedUser = { id: string; email: string; customerId: string; status: string };

/**
 * Spends an emailed token of one of `purposes`. Null when it is unknown,
 * spent, expired, of another purpose, or its person or customer is no longer
 * active (an invited person may redeem an invite). The first redemption wins:
 * two at once cannot both succeed.
 */
export async function redeemLoginToken(token: unknown, purposes: LinkPurpose[], now = new Date()): Promise<(RedeemedUser & { purpose: LinkPurpose }) | null | "sso_required"> {
	if (!isPortalTokenShape(token)) return null;
	const row = await prisma.portalLoginToken.findUnique({ where: { tokenHash: hashPortalToken(token) }, include: { user: { include: { customer: true } } } });
	if (!row || !tokenMatches(token, row.tokenHash)) return null;
	const purpose = row.purpose as LinkPurpose;
	if (!purposes.includes(purpose) || row.usedAt || row.expiresAt.getTime() <= now.getTime()) return null;
	const user = row.user;
	if (!user || user.customer?.status !== "active") return null;
	if (user.status === "disabled") return null;
	if (user.status === "invited" && purpose !== "invite") return null;
	// SHIELD: portal SSO — while enforced, an emailed link signs nobody in
	// (break-glass excepted); the link is left unspent.
	if (await ssoBlocksLocalSignIn(user.customerId, user.id)) return "sso_required";
	const spent = await prisma.portalLoginToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
	if (spent.count !== 1) return null;
	return { id: user.id, email: user.email, customerId: user.customerId, status: user.status, purpose };
}
