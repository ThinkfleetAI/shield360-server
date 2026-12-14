import { randomBytes } from "crypto";
import { BROWSER_KEY_PATTERN, BROWSER_KEY_PREFIX } from "./shared";

// SHIELD: browser monitoring (RUM) — public browser keys. 24 random bytes,
// url-safe: unguessable enough that one site's key cannot be found by trying,
// though it is not a secret (every visitor's browser has it).

export const newBrowserKey = () => `${BROWSER_KEY_PREFIX}${randomBytes(24).toString("base64url")}`;
export const isBrowserKey = (value: unknown): value is string => typeof value === "string" && BROWSER_KEY_PATTERN.test(value);

/** Secret API keys (lib/platform/api-keys/refusal.ts): never accepted from a browser. */
const SECRET_KEY_PREFIX = "shield360-";
/** A value that looks like a secret API key. */
export const looksLikeSecretKey = (value: unknown): boolean => typeof value === "string" && value.trim().startsWith(SECRET_KEY_PREFIX);
