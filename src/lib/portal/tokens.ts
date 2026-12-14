import { createHash, randomBytes } from "node:crypto";
import { constantTimeEqual } from "@/lib/licensing/verify";

// SHIELD: customer portal — bearer tokens (session cookies, emailed links).
// 32 random bytes, base64url. Only the SHA-256 is stored, so a database read
// never yields a usable token; lookups are by hash and the found hash is
// compared again in constant time.

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const newPortalToken = () => randomBytes(32).toString("base64url");

export const hashPortalToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/** Whether a string has the shape of a token we issued. */
export const isPortalTokenShape = (value: unknown): value is string => typeof value === "string" && TOKEN.test(value);

/** Whether `token` hashes to `storedHash`, without a timing signal. */
export const tokenMatches = (token: string, storedHash: string) => constantTimeEqual(hashPortalToken(token), storedHash);

/** A key for rate limits and logs that does not reveal the address. */
export const emailKey = (email: string) => createHash("sha256").update(`portal:${email}`, "utf8").digest("hex").slice(0, 32);
