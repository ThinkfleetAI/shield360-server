import { createHash, createHmac } from "crypto";
import { appUrl } from "@/lib/mail/invitations";
import { delegatedScopeOf, type ToolAction } from "../types";
import { parseJws, signJws, signatureValid, type SigningKey } from "../signing";

// SHIELD: agent passports — what an enrolled agent shows a receiver (an API,
// an MCP server) to prove who it is, who runs it and, when it acts for a
// person, that it does. Sent in the `Shield360-Agent` header, never in
// Authorization: the receiver's own credentials still decide what the call
// may do. A compact JWS signed with the environment's attestation key
// (signing.ts), lifetime at most five minutes, for exactly one receiver.
//
// The person appears only as a pairwise id: HMAC-SHA256 of their user id and
// the audience under a server secret, so it is stable per person per
// receiver, cannot be linked across receivers, and is never their id or
// email. Only their email domain is said.
//
// Pure: no database, no clock but the one passed in. The issuer (issue.ts)
// and the public verify route (verify.ts) build on it, and the SDK verifiers
// (shield360/agents) follow the same steps and reason codes.

type Env = Record<string, string | undefined>;

export const PASSPORT_TYPE = "shield360-agent+jwt";
export const PASSPORT_HEADER = "Shield360-Agent";

export const PASSPORT_LIMITS = {
	/** The longest a passport lives. */
	lifetimeSeconds: 300,
	/** Clock skew a verifier allows either side. */
	skewSeconds: 60,
	maxScopes: 32,
	audience: 253,
} as const;

/**
 * How strongly Shield360 stands behind the person in `act`, strongest first:
 *
 *   delegated   a member who, while signed in, gave this agent a standing
 *               grant Shield360 records and that is still live: a mandate
 *               (agent mandates) or an OAuth consent at the gateway
 *   named       a member whose role lets agents act for them, named by
 *               whoever holds the agent's token
 *   unverified  named, but not a member of the operator's organisation
 */
export const ASSURANCE_LEVELS = ["delegated", "named", "unverified"] as const;
export type Assurance = (typeof ASSURANCE_LEVELS)[number];

export type PassportAct = {
	/** Pairwise id: of the user id for a member, of the one-way reference otherwise. */
	sub: string;
	domain: string | null;
	assurance: Assurance;
	/** For "delegated": the standing grant behind it. */
	via?: "mandate" | "oauth_consent";
	/** For "delegated" by a mandate. */
	mandate?: { id: string; expiresAt: string };
};

export type PassportAgent = {
	id: string;
	name: string;
	purpose?: string;
	status: "enrolled" | "not_enrolled";
	/** The run context it asked from (X-Shield360-Environment), or null. */
	environment: string | null;
	/** The profile's risk tier: low | medium | high; null when not enrolled. */
	risk: string | null;
	/** The email domain of the person accountable for it; never who they are. */
	owner: { domain: string | null } | null;
	/** Its last access-review attestation (ISO), or null. */
	reviewedAt: string | null;
	/** When it was enrolled (its profile was created, ISO), or null. */
	enrolledAt: string | null;
};

export type PassportClaims = {
	iss: string;
	/** "agent:<id>" */
	sub: string;
	/** The receiver: a host name or an https origin. */
	aud: string;
	iat: number;
	exp: number;
	/** The passport's id; a receiver accepts each once. */
	jti: string;
	agent: PassportAgent;
	operator: { id: string; name: string; domain: string | null };
	/** Present whenever the agent names a person it acts for. */
	act?: PassportAct;
	/** Space-separated; absent when the agent asked to present none. */
	scope?: string;
	decision: { id: string; policyVersion: string };
};

/** Why a passport is not valid. Stable codes: the SDK verifiers and receivers' logs keep them. */
export const PASSPORT_REASONS = [
	"malformed",
	"unsupported_alg",
	"untrusted_issuer",
	"unknown_key",
	"bad_signature",
	"expired",
	"not_yet_valid",
	"lifetime_too_long",
	"wrong_audience",
	"revoked",
	"unknown_passport",
] as const;
export type PassportReason = (typeof PASSPORT_REASONS)[number];

/** The issuer this deployment names in `iss` (its base URL); keys are at `${iss}/api/agent-passports/keys`. */
export function passportIssuer(env: Env = process.env): string {
	return appUrl(env) || "shield360";
}

// ---------------------------------------------------------------- input

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);
const SCOPE = /^[A-Za-z0-9_.:-]{1,64}$/;

export type Audience = {
	/** As it goes in `aud`: a lower-case host name, or an https origin. */
	aud: string;
	/** The host the destination decision is made for. */
	host: string;
	origin: boolean;
};

/** A receiver as a host name ("api.servflo.ai") or an https origin ("https://api.servflo.ai:8443"); null when it is neither. */
export function parseAudience(raw: unknown): Audience | null {
	if (typeof raw !== "string") return null;
	const value = raw.trim().toLowerCase();
	if (!value || value.length > PASSPORT_LIMITS.audience + 16) return null;
	if (value.includes("://")) {
		if (!value.startsWith("https://")) return null;
		// An origin only: no credentials, path, query or fragment (one trailing "/" is fine).
		const rest = value.slice("https://".length);
		const slash = rest.indexOf("/");
		if (/[?#@\\\s]/.test(rest) || (slash >= 0 && slash !== rest.length - 1)) return null;
		let url: URL;
		try {
			url = new URL(value);
		} catch {
			return null;
		}
		if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/" || !HOST.test(url.hostname)) return null;
		return { aud: url.origin, host: url.hostname, origin: true };
	}
	const host = value.replace(/\.$/, "");
	return HOST.test(host) ? { aud: host, host, origin: false } : null;
}

/**
 * Whether a passport's `aud` is this receiver. Hosts compare
 * case-insensitively; a host on either side matches an origin with that
 * host; two origins must be the same origin.
 */
export function audienceMatches(claimed: string, receiver: string): boolean {
	const a = parseAudience(claimed);
	const b = parseAudience(receiver);
	if (!a || !b) return false;
	if (a.aud === b.aud) return true;
	if (a.origin && b.origin) return false;
	return a.host === b.host;
}

/** The scopes an agent asks to present: at most 32, each [A-Za-z0-9_.:-]{1,64}, duplicates dropped. Null when malformed. */
export function parseScopes(raw: unknown): string[] | null {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw) || raw.length > PASSPORT_LIMITS.maxScopes) return null;
	const out: string[] = [];
	for (const s of raw) {
		if (typeof s !== "string" || !SCOPE.test(s)) return null;
		if (!out.includes(s)) out.push(s);
	}
	return out;
}

const RANK: Record<ToolAction, number> = { read: 0, write: 1, delete: 2 };

/**
 * The action the passport is decided as, for the on-behalf-of check: the
 * strongest its scopes name ("jobs.read" read, "invoices.write" write, an
 * unknown verb write), read when it names none.
 */
export function actionOfScopes(scopes: string[]): ToolAction {
	return scopes.map((s) => delegatedScopeOf(s)).reduce<ToolAction>((max, a) => (RANK[a] > RANK[max] ? a : max), "read");
}

// ---------------------------------------------------------------- the person

const DEV_PAIRWISE_SECRET = "shield360-dev-agent-passport-pairwise";

/**
 * The secret pairwise ids are keyed with: SHIELD360_AGENT_PASSPORT_SECRET, or
 * one derived for this purpose from SHIELD360_VAULT_ENCRYPTION_KEY /
 * NEXTAUTH_SECRET. A fixed development value outside production; production
 * without any of them refuses to issue. Changing it changes every pairwise id
 * receivers have seen.
 */
export function pairwiseSecret(env: Env = process.env): Buffer {
	const own = env.SHIELD360_AGENT_PASSPORT_SECRET?.trim();
	if (own) return Buffer.from(own, "utf8");
	const server = env.SHIELD360_VAULT_ENCRYPTION_KEY || env.NEXTAUTH_SECRET;
	if (server) return createHash("sha256").update(`agent-passport-pairwise\u0000${server}`, "utf8").digest();
	if (env.NODE_ENV === "production") throw new Error("No agent passport secret configured. Set SHIELD360_AGENT_PASSPORT_SECRET or SHIELD360_VAULT_ENCRYPTION_KEY.");
	return Buffer.from(DEV_PAIRWISE_SECRET, "utf8");
}

/** base64url(HMAC-SHA256(secret, personId + "\n" + aud)), first 22 characters. */
export function pairwiseId(secret: Buffer | string, personId: string, aud: string): string {
	return createHmac("sha256", secret).update(`${personId}\n${aud}`, "utf8").digest("base64url").slice(0, 22);
}

/** The lower-case domain of an email address; null when it has none. */
export function emailDomain(email: string | null | undefined): string | null {
	const at = (email || "").lastIndexOf("@");
	if (at < 1) return null;
	const domain = (email as string).slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
	return HOST.test(domain) ? domain : null;
}

// ---------------------------------------------------------------- signing

export function signPassport(claims: PassportClaims, key: SigningKey): string {
	return signJws(PASSPORT_TYPE, claims, key);
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

function wellFormed(c: Record<string, unknown>): c is PassportClaims {
	const agent = c.agent as Record<string, unknown> | undefined;
	const operator = c.operator as Record<string, unknown> | undefined;
	return (
		isStr(c.iss) &&
		isStr(c.sub) &&
		isStr(c.aud) &&
		isStr(c.jti) &&
		isNum(c.iat) &&
		isNum(c.exp) &&
		!!agent &&
		typeof agent === "object" &&
		isStr(agent.id) &&
		!!operator &&
		typeof operator === "object" &&
		isStr(operator.id) &&
		(c.scope === undefined || typeof c.scope === "string")
	);
}

export type PassportCheck = { valid: true; claims: PassportClaims; kid: string } | { valid: false; reason: PassportReason; claims?: PassportClaims };

export type PassportCheckOptions = {
	/** Issuers trusted, by `iss`. */
	issuers: string[];
	/** This receiver. */
	audience: string;
	/** The public key (SPKI PEM) a key id names; null when unknown. */
	keyFor: (kid: string) => Promise<string | null> | string | null;
	now?: Date;
	skewSeconds?: number;
};

/**
 * The offline checks, in the contract's order: parse, issuer, key and
 * signature, time, audience. Replay and the issuer's live state are the
 * caller's.
 */
export async function checkPassport(token: unknown, options: PassportCheckOptions): Promise<PassportCheck> {
	const parsed = parseJws<Record<string, unknown>>(token, PASSPORT_TYPE);
	if (!parsed.ok) return { valid: false, reason: parsed.reason };
	const claims = parsed.jws.claims;
	if (!wellFormed(claims)) return { valid: false, reason: "malformed" };
	const trusted = options.issuers.map((i) => i.replace(/\/$/, ""));
	if (!trusted.includes(claims.iss.replace(/\/$/, ""))) return { valid: false, reason: "untrusted_issuer" };
	const pem = await options.keyFor(parsed.jws.kid);
	if (!pem) return { valid: false, reason: "unknown_key" };
	if (!signatureValid(parsed.jws, pem)) return { valid: false, reason: "bad_signature" };
	const now = Math.floor((options.now ?? new Date()).getTime() / 1000);
	const skew = options.skewSeconds ?? PASSPORT_LIMITS.skewSeconds;
	if (claims.exp <= now - skew) return { valid: false, reason: "expired", claims };
	if (claims.iat > now + skew) return { valid: false, reason: "not_yet_valid", claims };
	if (claims.exp - claims.iat > PASSPORT_LIMITS.lifetimeSeconds) return { valid: false, reason: "lifetime_too_long", claims };
	if (!audienceMatches(claims.aud, options.audience)) return { valid: false, reason: "wrong_audience", claims };
	return { valid: true, claims, kid: parsed.jws.kid };
}
