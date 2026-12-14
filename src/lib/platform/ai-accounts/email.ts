import { createHmac } from "crypto";
import type { AiAccountSettings } from "./settings";

// What of an AI account's email is kept.
//
// The email a tool is signed in with is a work identity when it is on the
// company's domain, and somebody's private address when it is not. The two are
// kept differently (data minimisation, decided 2026-10-01: nothing sensitive
// is stored unless the organisation opts in):
//
//   company domain   kept in full while "Capture AI account emails" is on;
//   any other        kept as a masked form (j•••@gmail.com) and a keyed hash,
//                    so the same personal account is recognised across
//                    machines without being stored; in full only when an
//                    administrator opts in, encrypted at rest, and shown only
//                    through an audited reveal.
//
// With capture off, only the keyed hash and the domain are kept.

export const MASK_CHAR = "•";

const EMAIL = /^[^\s@]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63}$/i;
const LOGIN = /^[a-z0-9-]{1,39}$/i;

export function normaliseEmail(value: unknown): string {
	if (typeof value !== "string") return "";
	const email = value.trim().toLowerCase();
	return EMAIL.test(email) ? email : "";
}

export function normaliseLogin(value: unknown): string {
	if (typeof value !== "string") return "";
	const login = value.trim().toLowerCase();
	return LOGIN.test(login) ? login : "";
}

export function domainOf(email: string): string {
	const at = email.lastIndexOf("@");
	return at > 0 ? email.slice(at + 1).toLowerCase() : "";
}

/** j•••@gmail.com: the first character of the local part and the domain. */
export function maskEmail(email: string): string {
	const normal = normaliseEmail(email);
	if (!normal) return "";
	const at = normal.lastIndexOf("@");
	return `${normal[0]}${MASK_CHAR.repeat(3)}${normal.slice(at)}`;
}

/** j••• for a GitHub login. */
export function maskLogin(login: string): string {
	const normal = normaliseLogin(login);
	return normal ? `${normal[0]}${MASK_CHAR.repeat(3)}` : "";
}

/**
 * Keyed hash of an account identifier under the organisation's own key, so the
 * same account is recognised on two machines without being stored. "" without
 * a key: an unkeyed hash of an email is reversed by hashing a mailing list.
 */
export function accountHash(key: string | null | undefined, kind: "email" | "login", identifier: string): string {
	if (!key || !identifier) return "";
	return createHmac("sha256", key).update(`ai-account:${kind}:${identifier}`, "utf8").digest("hex").slice(0, 32);
}

/**
 * The hash a collector sends in place of an email or login when the
 * organisation does not capture AI account emails: HMAC-SHA256 under the
 * environment's guard fingerprint key, first 32 hex characters
 * (cli/internal/collector/accountid Minimise). The platform computes it over
 * Copilot seat logins to match them.
 */
export function collectorIdentifierHash(key: string, kind: "email" | "login", identifier: string): string {
	if (!key || !identifier) return "";
	return createHmac("sha256", key).update(`ai-account:${kind}:${identifier}`, "utf8").digest("hex").slice(0, 32);
}

/**
 * Public mailbox providers. An email on one of these is never a company
 * domain, whatever an administrator's member list suggests.
 */
export const PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
	"gmail.com",
	"googlemail.com",
	"outlook.com",
	"hotmail.com",
	"live.com",
	"msn.com",
	"yahoo.com",
	"ymail.com",
	"icloud.com",
	"me.com",
	"mac.com",
	"aol.com",
	"proton.me",
	"protonmail.com",
	"pm.me",
	"gmx.com",
	"gmx.de",
	"web.de",
	"mail.com",
	"zoho.com",
	"yandex.com",
	"yandex.ru",
	"qq.com",
	"163.com",
	"fastmail.com",
	"hey.com",
	"tutanota.com",
]);

export type EmailStorageSettings = {
	/** "Capture AI account emails". */
	captureEmails: boolean;
	/** Keep personal emails in full (encrypted, revealed only with the audited permission). */
	storePersonalEmails: boolean;
};

export type StoredIdentifier = {
	kind: "email" | "login" | "";
	domain: string;
	masked: string;
	hash: string;
	/** The identifier in full, to be encrypted before it is written; "" when it is not kept. */
	full: string;
	/** What was kept: full | masked | hash | none. */
	stored: "full" | "masked" | "hash" | "none";
};

/**
 * Decide what of an identifier is kept. `company` is whether the identifier
 * itself is the company's (an email on a company domain, or a GitHub login
 * holding a company Copilot seat).
 */
export function storedIdentifier(
	input: { email: string; login: string },
	company: boolean,
	settings: EmailStorageSettings,
	hashKey: string | null | undefined
): StoredIdentifier {
	const email = normaliseEmail(input.email);
	const login = email ? "" : normaliseLogin(input.login);
	if (!email && !login) return { kind: "", domain: "", masked: "", hash: "", full: "", stored: "none" };

	const kind = email ? "email" : "login";
	const identifier = email || login;
	const domain = email ? domainOf(email) : "";
	const hash = accountHash(hashKey, kind, identifier);
	const masked = email ? maskEmail(email) : maskLogin(login);

	if (!settings.captureEmails) {
		return { kind, domain, masked: "", hash, full: "", stored: hash ? "hash" : "none" };
	}
	if (company || settings.storePersonalEmails) {
		return { kind, domain, masked, hash, full: identifier, stored: "full" };
	}
	return { kind, domain, masked, hash, full: "", stored: "masked" };
}

/** Company domains: the listed ones, else the organisation's members' non-public domains. */
export function companyDomains(settings: AiAccountSettings, memberEmails: readonly string[]): Set<string> {
	if (settings.emailDomains.length) return new Set(settings.emailDomains.map((d) => d.toLowerCase()));
	const domains = new Set<string>();
	for (const email of memberEmails) {
		const domain = domainOf(normaliseEmail(email));
		if (domain && !PUBLIC_EMAIL_DOMAINS.has(domain) && !domain.endsWith(".invalid")) domains.add(domain);
	}
	return domains;
}
