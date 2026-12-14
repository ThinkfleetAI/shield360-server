import { createHash, randomBytes, timingSafeEqual } from "crypto";
import prisma from "@/lib/prisma";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { portalHostDecision, portalUrl } from "@/lib/portal/host";
import type { PortalSsoErrorCode } from "@/lib/portal/sso/types";

// SHIELD: customer portal SSO — what every SSO route shares.
//
// A sign-in is bound to the browser that started it. /login sets a random
// value in a short-lived cookie (shield360_portal_sso, path /api/portal/sso)
// and stores only its SHA-256 with the outstanding request; the ACS and the
// OIDC callback accept an answer only when the same browser brings the same
// value back. So a response or code captured elsewhere cannot be finished in
// somebody else's browser (login CSRF), and each request is used once.
//
// The cookie is SameSite=None because the SAML ACS is a cross-site POST from
// the identity provider; it is Secure, HttpOnly, host-only and scoped to the
// SSO routes, and it is cleared once the sign-in finishes.
//
// Where the browser lands afterwards is decided when the sign-in starts and
// stored server-side: RelayState from the provider is never followed, and
// only portal page paths are accepted (open-redirect safe).

export const SSO_COOKIE = "shield360_portal_sso";
export const SSO_REQUEST_TTL_MS = 10 * 60 * 1000;
const COOKIE_PATH = "/api/portal/sso";

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export const newBinding = () => randomBytes(32).toString("base64url");

export function bindingCookie(value: string): string {
	return `${SSO_COOKIE}=${value}; Path=${COOKIE_PATH}; HttpOnly; Secure; SameSite=None; Max-Age=${Math.floor(SSO_REQUEST_TTL_MS / 1000)}`;
}

export function clearedBindingCookie(): string {
	return `${SSO_COOKIE}=; Path=${COOKIE_PATH}; HttpOnly; Secure; SameSite=None; Max-Age=0`;
}

/** The binding value the browser carried, or null. */
export function bindingFromRequest(request: Request): string | null {
	const header = request.headers.get("cookie");
	if (!header) return null;
	for (const part of header.split(";")) {
		const index = part.indexOf("=");
		if (index < 0 || part.slice(0, index).trim() !== SSO_COOKIE) continue;
		const value = part.slice(index + 1).trim();
		return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
	}
	return null;
}

/** Constant-time comparison of two hex digests. */
export function sameHash(a: string | null | undefined, b: string | null | undefined): boolean {
	if (!a || !b || a.length !== b.length) return false;
	return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** A portal page path to land on after sign-in; anything else becomes /home. */
export function safeReturnTo(value: unknown): string {
	if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.length > 256) return "/home";
	if (!/^\/[A-Za-z0-9/_-]*$/.test(value)) return "/home";
	const decision = portalHostDecision(value);
	if (decision.kind !== "rewrite") return "/home";
	// Signed-out pages are not somewhere to land once signed in.
	if (/^\/(sign-in|magic-link|forgot-password|reset-password|accept-invite)\b/.test(value)) return "/home";
	return value;
}

/** An absolute portal URL for a path, falling back to a relative one when the host is unset. */
export const portalLocation = (path: string) => portalUrl(path) || path;

/** The sign-in page with an error it knows how to explain. */
export function toPortalSignIn(error: PortalSsoErrorCode, headers: Record<string, string> = {}): Response {
	return new Response(null, {
		status: 303,
		headers: { Location: portalLocation(`/sign-in?sso_error=${error}`), "Cache-Control": "private, no-store", ...headers },
	});
}

/** Requests per client address per minute on the unauthenticated SSO routes. */
export async function ssoRateLimited(request: Request, bucket: string, limit = 60): Promise<boolean> {
	const address = clientAddress(request.headers) || "unknown";
	const result = await getLimiter().consume(`portal:sso:${bucket}:${address}`, limit, 60_000);
	return !result.allowed;
}

/** Removes outstanding requests and remembered assertions that have expired. */
export async function purgeExpiredSso(now = new Date()): Promise<void> {
	try {
		await Promise.all([
			prisma.portalSsoRequest.deleteMany({ where: { expiresAt: { lt: now } } }),
			prisma.portalSsoAssertion.deleteMany({ where: { expiresAt: { lt: now } } }),
		]);
	} catch {
		// Housekeeping must not stand in the way of signing in.
	}
}
