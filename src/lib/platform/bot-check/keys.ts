import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { BOT_CHECK_PUBLIC_PREFIX, BOT_CHECK_SECRET_PREFIX } from "./types";

// SHIELD: Shield360 Bot Check — keys and the values derived from them.
//
// The secret has 256 random bits, so a plain SHA-256 is the right store: there
// is nothing to guess. A challenge is signed with a key derived for its site,
// so one site's token cannot pass as another's; the site secret itself cannot
// be that key, because it is only ever kept hashed.

type Env = Record<string, string | undefined>;

const DEV_SECRET = "shield360-bot-check-development-only";
const PUBLIC_KEY = new RegExp(`^${BOT_CHECK_PUBLIC_PREFIX}[A-Za-z0-9_-]{32}$`);
const SECRET_KEY = new RegExp(`^${BOT_CHECK_SECRET_PREFIX}[A-Za-z0-9_-]{43}$`);

export const newPublicKey = () => `${BOT_CHECK_PUBLIC_PREFIX}${randomBytes(24).toString("base64url")}`;
export const newSecret = () => `${BOT_CHECK_SECRET_PREFIX}${randomBytes(32).toString("base64url")}`;
export const isPublicKey = (value: unknown): value is string => typeof value === "string" && PUBLIC_KEY.test(value);
export const isSecret = (value: unknown): value is string => typeof value === "string" && SECRET_KEY.test(value);

export const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
export const hashSecret = sha256Hex;
export const secretHint = (secret: string) => secret.slice(-4);

/** Whether two hex hashes are equal, in constant time. */
export function hashesEqual(a: string, b: string): boolean {
	const left = Buffer.from(a, "utf8");
	const right = Buffer.from(b, "utf8");
	return left.length === right.length && timingSafeEqual(left, right);
}

/** The deployment's own secret; production without one refuses rather than signing with a known key. */
function serverSecret(env: Env): Buffer {
	const own = env.SHIELD360_BOT_CHECK_SECRET?.trim();
	if (own) return Buffer.from(own, "utf8");
	const server = env.SHIELD360_VAULT_ENCRYPTION_KEY || env.NEXTAUTH_SECRET;
	if (server) return createHash("sha256").update(`bot-check\u0000${server}`, "utf8").digest();
	if (env.NODE_ENV === "production") throw new Error("No bot check secret configured. Set SHIELD360_BOT_CHECK_SECRET or SHIELD360_VAULT_ENCRYPTION_KEY.");
	return Buffer.from(DEV_SECRET, "utf8");
}

/** The key that signs one site's challenges. */
export function challengeKey(siteId: string, env: Env = process.env): string {
	return createHmac("sha256", serverSecret(env)).update(`challenge\u0000${siteId}`, "utf8").digest("hex");
}

/** A visitor's address as kept: a keyed hash per site, so it links nothing across sites and cannot be reversed from a list of addresses without the server's key. */
export function visitorHash(siteId: string, address: string, env: Env = process.env): string {
	return createHmac("sha256", serverSecret(env)).update(`visitor\u0000${siteId}\u0000${address}`, "utf8").digest("hex").slice(0, 24);
}
