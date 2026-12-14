import { DOMParser } from "@xmldom/xmldom";

// SHIELD: SAML — reading an identity provider's metadata document.
//
// The three things sign-in needs from it: the provider's entity ID (the
// Issuer every response must carry), where to send people to sign in, and the
// certificates its signatures are checked against. Anything else in the
// document is ignored.
//
// A document type declaration is refused outright: SAML metadata never needs
// one, and it is how entity-expansion attacks arrive.

const MD = "urn:oasis:names:tc:SAML:2.0:metadata";
const DS = "http://www.w3.org/2000/09/xmldsig#";
const REDIRECT = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";

export type IdpMetadata = { entityId: string; ssoUrl: string; certificates: string[] };

export class MetadataError extends Error {
	constructor(readonly reason: "malformed" | "no_idp" | "no_sso_url" | "no_certificate") {
		super(reason);
		this.name = "MetadataError";
	}
}

const MAX_CERTIFICATES = 5;

function children(parent: Element, ns: string, local: string): Element[] {
	const out: Element[] = [];
	const list = parent.getElementsByTagNameNS(ns, local);
	for (let i = 0; i < list.length; i++) out.push(list.item(i) as Element);
	return out;
}

export function parseIdpMetadata(xml: string): IdpMetadata {
	if (typeof xml !== "string" || !xml.trim() || /<!DOCTYPE/i.test(xml)) throw new MetadataError("malformed");
	// SHIELD: @xmldom/xmldom 0.9 replaced the errorHandler object with onError
	// (it now throws "errorHandler object is no longer supported") and throws a
	// ParseError on a fatal error. An error or a fatal error is malformed.
	let failed = false;
	let doc: ReturnType<DOMParser["parseFromString"]> | undefined;
	try {
		doc = new DOMParser({
			onError: (level) => {
				if (level !== "warning") failed = true;
			},
		}).parseFromString(xml, "text/xml");
	} catch {
		failed = true;
	}
	if (failed || !doc?.documentElement) throw new MetadataError("malformed");

	// An EntityDescriptor, or the first one inside an EntitiesDescriptor that
	// describes an identity provider.
	const root = doc.documentElement as unknown as Element;
	const descriptors = root.localName === "EntityDescriptor" && root.namespaceURI === MD ? [root] : children(root, MD, "EntityDescriptor");
	const entity = descriptors.find((d) => children(d, MD, "IDPSSODescriptor").length > 0);
	if (!entity) throw new MetadataError("no_idp");
	const entityId = (entity.getAttribute("entityID") || "").trim();
	if (!entityId) throw new MetadataError("no_idp");
	const idp = children(entity, MD, "IDPSSODescriptor")[0];

	const sso = children(idp, MD, "SingleSignOnService").find((s) => s.getAttribute("Binding") === REDIRECT);
	const ssoUrl = (sso?.getAttribute("Location") || "").trim();
	if (!ssoUrl || !/^https:\/\//i.test(ssoUrl)) throw new MetadataError("no_sso_url");

	const certificates: string[] = [];
	for (const key of children(idp, MD, "KeyDescriptor")) {
		const use = key.getAttribute("use");
		if (use && use !== "signing") continue;
		for (const cert of children(key, DS, "X509Certificate")) {
			const text = (cert.textContent || "").replace(/\s+/g, "");
			if (text && /^[A-Za-z0-9+/=]+$/.test(text) && !certificates.includes(text)) certificates.push(text);
		}
	}
	if (!certificates.length) throw new MetadataError("no_certificate");
	return { entityId, ssoUrl, certificates: certificates.slice(0, MAX_CERTIFICATES) };
}

/** Fetches metadata from the provider's published URL, with the SSRF rules every outbound fetch follows. */
export async function fetchIdpMetadata(url: string, fetchImpl?: typeof fetch): Promise<string> {
	const { safeFetch } = await import("@/lib/platform/connectors/datasource/http/safe-fetch");
	// A self-hosted install may run its identity provider (ADFS, Keycloak)
	// inside its own network; the hosted service may not reach private
	// addresses. Cloud metadata addresses stay blocked either way.
	const selfHosted = (process.env.SHIELD360_DEPLOYMENT || "").trim() === "self-hosted";
	const body = await safeFetch<unknown>(url, {
		allowPrivateNetwork: selfHosted,
		maxResponseBytes: 512 * 1024,
		timeoutMs: 10_000,
		headers: { Accept: "application/samlmetadata+xml, application/xml, text/xml" },
		fetchImpl,
	});
	if (typeof body !== "string") throw new MetadataError("malformed");
	return body;
}
