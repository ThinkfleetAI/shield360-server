import { createHash, randomBytes } from "crypto";
import { SAML, ValidateInResponseTo, type CacheProvider, type Profile } from "@node-saml/node-saml";
import { serviceProviderUrls, ssoConfigRow, parseRoleMap } from "@/lib/sso/settings";

// SHIELD: SAML 2.0 sign-in for one organisation, with @node-saml/node-saml.
//
// What a response must pass before anybody is signed in:
//
//   - the assertion is signed by one of the provider's certificates (an
//     unsigned assertion is refused even inside a signed response);
//   - it is addressed to this organisation's own entity ID (audience), and
//     comes from the provider's entity ID (issuer);
//   - it is inside its NotBefore / NotOnOrAfter window, which it must have,
//     and no older than MAX_ASSERTION_AGE_MS;
//   - it answers a request this organisation sent, still outstanding
//     (InResponseTo) — or, only where the organisation allows IdP-initiated
//     sign-in, carries no InResponseTo at all;
//   - its ID has not been accepted before (replay), kept until it expires.

const db = async () => (await import("@/lib/prisma")).default;

const REQUEST_TTL_MS = 10 * 60_000;
const CLOCK_SKEW_MS = 60_000;
const MAX_ASSERTION_AGE_MS = 10 * 60_000;
const LOGIN_CODE_TTL_MS = 60_000;

export class SamlError extends Error {
	constructor(readonly reason: SamlFailure) {
		super(reason);
		this.name = "SamlError";
	}
}

export type SamlFailure =
	| "not_configured"
	| "invalid_response"
	| "idp_initiated_disabled"
	| "replayed"
	| "no_email";

/** InResponseTo bookkeeping in PostgreSQL, scoped to one organisation, so every pod sees it. */
export function requestCache(organisationId: string): CacheProvider {
	return {
		async saveAsync(key, value) {
			const prisma = await db();
			await prisma.samlRequest.create({
				data: { id: key, organisationId, value, expiresAt: new Date(Date.now() + REQUEST_TTL_MS) },
			});
			return { value, createdAt: Date.now() };
		},
		async getAsync(key) {
			if (!key) return null;
			const prisma = await db();
			const row = await prisma.samlRequest.findFirst({
				where: { id: key, organisationId, expiresAt: { gt: new Date() } },
				select: { value: true },
			});
			return row?.value ?? null;
		},
		async removeAsync(key) {
			if (!key) return null;
			const prisma = await db();
			await prisma.samlRequest.deleteMany({ where: { id: key, organisationId } });
			return key;
		},
	};
}

export type SamlContext = {
	organisationId: string;
	idpEntityId: string;
	idpSsoUrl: string;
	idpCertificates: string[];
	allowIdpInitiated: boolean;
	emailAttribute: string;
	nameAttribute: string;
	groupsAttribute: string;
	roleMap: Record<string, string>;
	syncRolesOnLogin: boolean;
};

/** The organisation's SAML settings, when SAML is on and complete. */
export async function samlContext(organisationId: string): Promise<SamlContext | null> {
	const row = await ssoConfigRow(organisationId);
	if (!row?.samlEnabled || !row.idpEntityId || !row.idpSsoUrl || !row.idpCertificates.length) return null;
	const { roleMapObject } = await import("@/lib/sso/settings");
	return {
		organisationId,
		idpEntityId: row.idpEntityId,
		idpSsoUrl: row.idpSsoUrl,
		idpCertificates: row.idpCertificates,
		allowIdpInitiated: row.allowIdpInitiated,
		emailAttribute: row.emailAttribute,
		nameAttribute: row.nameAttribute,
		groupsAttribute: row.groupsAttribute,
		roleMap: roleMapObject(parseRoleMap(row.roleMap)),
		syncRolesOnLogin: row.syncRolesOnLogin,
	};
}

/**
 * What a SAML client needs, whoever it signs in: a SaaS organisation here, a
 * customer portal customer in lib/portal/sso/saml.ts. Both go through the
 * same checks (samlClient and checkSamlResponse).
 */
export type SamlCore = {
	spEntityId: string;
	acsUrl: string;
	idpEntityId: string;
	idpSsoUrl: string;
	idpCertificates: string[];
	allowIdpInitiated: boolean;
	cache: CacheProvider;
};

export function samlClient(core: SamlCore): SAML {
	return new SAML({
		idpCert: core.idpCertificates,
		issuer: core.spEntityId,
		audience: core.spEntityId,
		callbackUrl: core.acsUrl,
		entryPoint: core.idpSsoUrl,
		idpIssuer: core.idpEntityId,
		wantAssertionsSigned: true,
		// Entra and Google sign only the assertion by default; the assertion's
		// own signature is what is required above.
		wantAuthnResponseSigned: false,
		validateInResponseTo: core.allowIdpInitiated ? ValidateInResponseTo.ifPresent : ValidateInResponseTo.always,
		requestIdExpirationPeriodMs: REQUEST_TTL_MS,
		acceptedClockSkewMs: CLOCK_SKEW_MS,
		maxAssertionAgeMs: MAX_ASSERTION_AGE_MS,
		cacheProvider: core.cache,
		// Let the provider choose how the person authenticated (password, MFA,
		// passkey) rather than demanding one class it may not use.
		disableRequestedAuthnContext: true,
		identifierFormat: null,
		signatureAlgorithm: "sha256",
	});
}

function coreFor(ctx: SamlContext, cache: CacheProvider = requestCache(ctx.organisationId)): SamlCore {
	const sp = serviceProviderUrls(ctx.organisationId);
	return {
		spEntityId: sp.entityId,
		acsUrl: sp.acsUrl,
		idpEntityId: ctx.idpEntityId,
		idpSsoUrl: ctx.idpSsoUrl,
		idpCertificates: ctx.idpCertificates,
		allowIdpInitiated: ctx.allowIdpInitiated,
		cache,
	};
}

export function samlFor(ctx: SamlContext, cache: CacheProvider = requestCache(ctx.organisationId)): SAML {
	return samlClient(coreFor(ctx, cache));
}

/** Only a path on this site: RelayState comes back through the provider and anyone can write one. */
export function safeRelayState(value: unknown): string | null {
	if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.length > 512) return null;
	return value;
}

/** Where to send somebody to sign in (SP-initiated). Records the request for InResponseTo. */
export async function authorizeUrl(ctx: SamlContext, relayState: string | null): Promise<string> {
	await purgeExpired();
	return samlFor(ctx).getAuthorizeUrlAsync(relayState || "", undefined, {});
}

/** SP metadata naming an entity ID and an ACS URL. */
export function spMetadataXml(spEntityId: string, acsUrl: string): string {
	return new SAML({
		idpCert: "unused",
		issuer: spEntityId,
		callbackUrl: acsUrl,
		wantAssertionsSigned: true,
		identifierFormat: null,
	}).generateServiceProviderMetadata(null, null);
}

export function serviceProviderMetadata(ctx: Pick<SamlContext, "organisationId">): string {
	const sp = serviceProviderUrls(ctx.organisationId);
	return spMetadataXml(sp.entityId, sp.acsUrl);
}

export type SamlIdentity = {
	email: string;
	name: string | null;
	groups: string[];
	nameId: string | null;
	idpInitiated: boolean;
};

type XmlNode = { $?: Record<string, string>; _?: string; [key: string]: unknown };
const first = (value: unknown): XmlNode | undefined => (Array.isArray(value) ? (value[0] as XmlNode) : undefined);

function attributeValues(profile: Profile, name: string): string[] {
	const attributes = (profile.attributes || {}) as Record<string, unknown>;
	const raw = attributes[name] ?? profile[name];
	const values = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
	return values.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean);
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}$/;

export type SamlResponseChecks = {
	emailAttribute: string;
	nameAttribute: string;
	groupsAttribute: string;
	/** Records an accepted assertion ID; throws when it was accepted before. */
	rememberAssertion: (assertionId: string, expiresAt: Date) => Promise<void>;
	/**
	 * Strict: the bearer confirmation must name the ACS (Recipient), and a
	 * Destination on the response must be the ACS. Without it, a Recipient
	 * that is present must match and Destination is not read.
	 */
	strict?: boolean;
};

/** The Destination attribute on the response element, or null. */
function responseDestination(profile: Profile): string | null {
	const xml = typeof profile.getSamlResponseXml === "function" ? profile.getSamlResponseXml() : "";
	if (!xml) return null;
	const match = /^[\s\S]*?<(?:[A-Za-z_][\w.-]*:)?Response\b([^>]*)>/.exec(xml);
	const attr = match ? /\sDestination\s*=\s*"([^"]*)"/.exec(match[1]) : null;
	return attr ? attr[1] : null;
}

/**
 * Checks a posted SAMLResponse for this organisation and returns who it names.
 * Throws SamlError for every refusal; the caller audits the reason.
 */
export async function validateSamlResponse(ctx: SamlContext, samlResponse: string): Promise<SamlIdentity> {
	await purgeExpired();
	return checkSamlResponse(coreFor(ctx), samlResponse, {
		emailAttribute: ctx.emailAttribute,
		nameAttribute: ctx.nameAttribute,
		groupsAttribute: ctx.groupsAttribute,
		rememberAssertion: async (assertionId, expiresAt) => {
			const prisma = await db();
			await prisma.samlAssertion.create({ data: { organisationId: ctx.organisationId, assertionId, expiresAt } });
		},
	});
}

/**
 * Checks a posted SAMLResponse against a SAML client's settings and returns
 * who it names. Throws SamlError for every refusal; the caller audits the reason.
 */
export async function checkSamlResponse(core: SamlCore, samlResponse: string, checks: SamlResponseChecks): Promise<SamlIdentity> {
	let profile: Profile | null;
	try {
		({ profile } = await samlClient(core).validatePostResponseAsync({ SAMLResponse: samlResponse }));
	} catch (error) {
		const message = error instanceof Error ? error.message : "";
		if (/InResponseTo is missing/i.test(message)) throw new SamlError("idp_initiated_disabled");
		throw new SamlError("invalid_response");
	}
	if (!profile) throw new SamlError("invalid_response");

	const assertion = (profile.getAssertion?.() as { Assertion?: XmlNode } | undefined)?.Assertion;
	const assertionId = assertion?.$?.ID;
	if (!assertion || !assertionId) throw new SamlError("invalid_response");
	// node-saml applies `idpIssuer` only to logout messages; the assertion's
	// own (signed) Issuer is checked here.
	if (profile.issuer !== core.idpEntityId) throw new SamlError("invalid_response");

	// node-saml checks the window only when one is present; an assertion
	// without an end is refused here, as is one confirmed for another ACS.
	const conditions = first(assertion.Conditions);
	const confirmation = first(first(first(assertion.Subject)?.SubjectConfirmation)?.SubjectConfirmationData);
	const notOnOrAfter = conditions?.$?.NotOnOrAfter || confirmation?.$?.NotOnOrAfter;
	if (!notOnOrAfter || Number.isNaN(Date.parse(notOnOrAfter))) throw new SamlError("invalid_response");
	const confirmedNotOnOrAfter = confirmation?.$?.NotOnOrAfter;
	if (confirmedNotOnOrAfter && Date.now() - CLOCK_SKEW_MS >= Date.parse(confirmedNotOnOrAfter)) throw new SamlError("invalid_response");
	const recipient = confirmation?.$?.Recipient;
	if (checks.strict && !recipient) throw new SamlError("invalid_response");
	if (recipient && recipient !== core.acsUrl) throw new SamlError("invalid_response");
	if (checks.strict) {
		const destination = responseDestination(profile);
		if (destination !== null && destination !== core.acsUrl) throw new SamlError("invalid_response");
	}

	const idpInitiated = !profile.inResponseTo;
	if (idpInitiated && !core.allowIdpInitiated) throw new SamlError("idp_initiated_disabled");

	// Replay: the assertion ID is accepted once, and remembered until it could
	// no longer be accepted anyway.
	const expiresAt = new Date(Math.min(Date.parse(notOnOrAfter), Date.now() + MAX_ASSERTION_AGE_MS) + CLOCK_SKEW_MS);
	try {
		await checks.rememberAssertion(assertionId.slice(0, 256), expiresAt);
	} catch {
		throw new SamlError("replayed");
	}

	const nameId = typeof profile.nameID === "string" ? profile.nameID.trim() : null;
	const emails = [...attributeValues(profile, checks.emailAttribute), ...(typeof profile.email === "string" ? [profile.email] : []), ...(nameId ? [nameId] : [])];
	const email = emails.map((e) => e.toLowerCase()).find((e) => EMAIL.test(e));
	if (!email) throw new SamlError("no_email");
	const name = attributeValues(profile, checks.nameAttribute)[0] || null;
	const groups = attributeValues(profile, checks.groupsAttribute).slice(0, 500);
	return { email, name: name ? name.slice(0, 256) : null, groups, nameId, idpInitiated };
}

/** Removes outstanding requests, accepted assertion IDs and login codes that have expired. */
export async function purgeExpired(now = new Date()): Promise<void> {
	try {
		const prisma = await db();
		await Promise.all([
			prisma.samlRequest.deleteMany({ where: { expiresAt: { lt: now } } }),
			prisma.samlAssertion.deleteMany({ where: { expiresAt: { lt: now } } }),
			prisma.samlLoginCode.deleteMany({ where: { expiresAt: { lt: now } } }),
		]);
	} catch {
		// Housekeeping must not stand in the way of signing in.
	}
}

const hashCode = (code: string) => createHash("sha256").update(code).digest("hex");

/** A one-minute, single-use code the sign-in page redeems for a session. Only its hash is stored. */
export async function issueLoginCode(organisationId: string, userId: string): Promise<string> {
	const code = randomBytes(32).toString("base64url");
	const prisma = await db();
	await prisma.samlLoginCode.create({
		data: { codeHash: hashCode(code), organisationId, userId, expiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MS) },
	});
	return code;
}

/** Redeems a login code once. Deleting it is the redemption, so a second attempt finds nothing. */
export async function redeemLoginCode(code: unknown): Promise<{ userId: string; organisationId: string } | null> {
	if (typeof code !== "string" || code.length < 32 || code.length > 128) return null;
	const prisma = await db();
	try {
		const row = await prisma.samlLoginCode.delete({ where: { codeHash: hashCode(code) } });
		if (row.expiresAt.getTime() <= Date.now()) return null;
		return { userId: row.userId, organisationId: row.organisationId };
	} catch {
		return null;
	}
}
