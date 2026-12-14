import { randomBytes } from "crypto";

// SHIELD: SAML — the email domains an organisation claims.
//
// A domain is what lets an organisation's identity provider speak for an
// address it did not invite: sign-in discovery ("you@acme.com signs in through
// Acme's provider"), admitting a newcomer, and SCIM linking an account that
// already exists. Claiming one is not enough; it counts once the organisation
// has proved control of it with a DNS TXT record, and a domain belongs to one
// organisation at most.

const db = async () => (await import("@/lib/prisma")).default;

export const TXT_PREFIX = "shield360-domain-verification=";
const DOMAIN = /^(?=.{3,253}$)(?!-)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;

/** A lower-case domain name, or null when it is not one. */
export function normaliseDomain(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const domain = raw.trim().toLowerCase().replace(/\.$/, "");
	return DOMAIN.test(domain) && !domain.split(".").some((label) => label.startsWith("-") || label.endsWith("-")) ? domain : null;
}

export function emailDomain(email: string): string | null {
	const at = email.lastIndexOf("@");
	return at > 0 ? normaliseDomain(email.slice(at + 1)) : null;
}

export const newVerificationToken = () => randomBytes(18).toString("base64url");

export const txtRecordFor = (token: string) => `${TXT_PREFIX}${token}`;

export type TxtLookup = (name: string) => Promise<string[][]>;

const defaultLookup: TxtLookup = async (name) => (await import("dns")).promises.resolveTxt(name);

/** Whether the domain publishes the organisation's verification record. */
export async function domainPublishesToken(domain: string, token: string, lookup: TxtLookup = defaultLookup): Promise<boolean> {
	try {
		const records = await lookup(domain);
		const expected = txtRecordFor(token);
		return records.some((chunks) => chunks.join("") === expected);
	} catch {
		return false;
	}
}

/** The organisation that has verified this domain, if any. */
export async function organisationForVerifiedDomain(domain: string | null): Promise<string | null> {
	if (!domain) return null;
	const prisma = await db();
	const row = await prisma.organisationSsoDomain.findUnique({ where: { domain }, select: { organisationId: true, verifiedAt: true } });
	return row?.verifiedAt ? row.organisationId : null;
}

/** Whether this organisation has verified the email's domain. */
export async function organisationOwnsEmail(organisationId: string, email: string): Promise<boolean> {
	return (await organisationForVerifiedDomain(emailDomain(email))) === organisationId;
}
