import type { CacheProvider } from "@node-saml/node-saml";
import prisma from "@/lib/prisma";
import { checkSamlResponse, samlClient, spMetadataXml, type SamlCore, type SamlIdentity } from "@/lib/sso/saml/service";
import { purgeExpiredSso, sameHash, SSO_REQUEST_TTL_MS } from "@/lib/portal/sso/flow";
import { portalSsoUrls } from "@/lib/portal/sso/urls";
import type { SsoConfigRow } from "@/lib/portal/sso/config";

// SHIELD: customer portal SSO — SAML 2.0 for one portal customer, through the
// same node-saml client and checks the SaaS uses (lib/sso/saml/service.ts):
// assertion signature by a configured certificate, audience = this
// customer's entity ID, issuer = the configured IdP, NotOnOrAfter required
// with a minute's clock skew, at most ten minutes old, InResponseTo always
// (no IdP-initiated sign-in), single-use assertion IDs. Strict mode adds:
// the bearer confirmation must name this customer's ACS (Recipient), and the
// response's Destination, when present, must be it too.
//
// Outstanding requests live in PortalSsoRequest, scoped to the customer and
// bound to the browser that started them (flow.ts).

export type PortalSamlContext = {
	customerId: string;
	idpEntityId: string;
	idpSsoUrl: string;
	idpCertificates: string[];
	emailAttribute: string;
	nameAttribute: string;
};

export function portalSamlContext(row: SsoConfigRow): PortalSamlContext | null {
	if (row.protocol !== "saml" || !row.samlIdpEntityId || !row.samlIdpSsoUrl || !row.samlIdpCertificates.length) return null;
	return {
		customerId: row.customerId,
		idpEntityId: row.samlIdpEntityId,
		idpSsoUrl: row.samlIdpSsoUrl,
		idpCertificates: row.samlIdpCertificates,
		emailAttribute: row.samlEmailAttribute,
		nameAttribute: row.samlNameAttribute,
	};
}

/** What the ACS learns about the request it answered. */
export type MatchedRequest = { returnTo: string | null };

/**
 * InResponseTo bookkeeping for one customer. Starting a sign-in records the
 * request with the browser binding and landing page; answering it finds the
 * request only for the same customer and the same binding.
 */
export function portalRequestCache(customerId: string, bindingHash: string, opts: { returnTo?: string; matched?: MatchedRequest } = {}): CacheProvider {
	return {
		async saveAsync(key, value) {
			await prisma.portalSsoRequest.create({
				data: { id: key, customerId, protocol: "saml", bindingHash, value, returnTo: opts.returnTo ?? null, expiresAt: new Date(Date.now() + SSO_REQUEST_TTL_MS) },
			});
			return { value, createdAt: Date.now() };
		},
		async getAsync(key) {
			if (!key) return null;
			const row = await prisma.portalSsoRequest.findFirst({ where: { id: key, customerId, protocol: "saml", expiresAt: { gt: new Date() } } });
			if (!row || !sameHash(row.bindingHash, bindingHash)) return null;
			if (opts.matched) opts.matched.returnTo = row.returnTo;
			return row.value ?? null;
		},
		async removeAsync(key) {
			if (!key) return null;
			await prisma.portalSsoRequest.deleteMany({ where: { id: key, customerId, protocol: "saml" } });
			return key;
		},
	};
}

function coreFor(ctx: PortalSamlContext, cache: CacheProvider): SamlCore {
	const urls = portalSsoUrls(ctx.customerId);
	if (!urls) throw new Error("The customer portal host is not configured.");
	return {
		spEntityId: urls.entityId,
		acsUrl: urls.acsUrl,
		idpEntityId: ctx.idpEntityId,
		idpSsoUrl: ctx.idpSsoUrl,
		idpCertificates: ctx.idpCertificates,
		allowIdpInitiated: false,
		cache,
	};
}

/** Where to send the browser to sign in. Records the request for InResponseTo. */
export async function portalSamlAuthorizeUrl(ctx: PortalSamlContext, bindingHash: string, returnTo: string): Promise<string> {
	await purgeExpiredSso();
	// RelayState is left empty: where to land is stored with the request.
	return samlClient(coreFor(ctx, portalRequestCache(ctx.customerId, bindingHash, { returnTo }))).getAuthorizeUrlAsync("", undefined, {});
}

/** Checks a posted SAMLResponse for this customer and browser. Throws SamlError on every refusal. */
export async function validatePortalSamlResponse(ctx: PortalSamlContext, samlResponse: string, bindingHash: string): Promise<SamlIdentity & MatchedRequest> {
	await purgeExpiredSso();
	const matched: MatchedRequest = { returnTo: null };
	const identity = await checkSamlResponse(coreFor(ctx, portalRequestCache(ctx.customerId, bindingHash, { matched })), samlResponse, {
		emailAttribute: ctx.emailAttribute,
		nameAttribute: ctx.nameAttribute,
		groupsAttribute: "groups",
		strict: true,
		rememberAssertion: async (assertionId, expiresAt) => {
			await prisma.portalSsoAssertion.create({ data: { customerId: ctx.customerId, assertionId, expiresAt } });
		},
	});
	return { ...identity, returnTo: matched.returnTo };
}

/** This customer's SP metadata (entity ID and ACS). Null when the portal host is unset. */
export function portalSpMetadata(customerId: string): string | null {
	const urls = portalSsoUrls(customerId);
	return urls ? spMetadataXml(urls.entityId, urls.acsUrl) : null;
}
