import { createHash, timingSafeEqual } from "crypto";
import { SIGNAL_SECRET_HEADER } from "@/constants/route";

/**
 * SHIELD: the shared secret between the platform and the bundled collector's
 * shield360enrich processor, for the span-rule routes under
 * /api/internal/alerts/. Adapted from upstream OpenLIT 89aaf4f3e
 * (src/client/src/helpers/server/engine-auth.ts), renamed.
 *
 * It is deliberately separate from CRON_JOB_SECRET so a leaked cron token
 * cannot forge alerts, and it has no development fallback: when
 * SHIELD360_SIGNAL_SECRET is unset the routes are closed. Node runtime only
 * (route handlers); the middleware only checks that the header is present.
 */
export { SIGNAL_SECRET_HEADER };
export const SIGNAL_SECRET_ENV = "SHIELD360_SIGNAL_SECRET";
/** Shorter secrets are treated as unset. */
export const MIN_SIGNAL_SECRET_LENGTH = 32;

export function getSignalSecret(env: Record<string, string | undefined> = process.env): string | null {
	const secret = (env[SIGNAL_SECRET_ENV] || "").trim();
	return secret.length >= MIN_SIGNAL_SECRET_LENGTH ? secret : null;
}

function digest(value: string): Buffer {
	return createHash("sha256").update(value).digest();
}

/** Constant-time check of the signal secret header. Fails closed when no secret is configured. */
export function isValidSignalRequest(
	request: { headers: { get(name: string): string | null } },
	env: Record<string, string | undefined> = process.env
): boolean {
	const expected = getSignalSecret(env);
	if (!expected) return false;
	const provided = request.headers.get(SIGNAL_SECRET_HEADER) ?? "";
	if (!provided) return false;
	// Both sides hashed first, so the comparison is over equal lengths and
	// takes the same time whatever was sent.
	return timingSafeEqual(digest(provided), digest(expected));
}
