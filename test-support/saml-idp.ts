// SHIELD: a test SAML identity provider — a freshly generated RSA key and
// self-signed X.509 certificate (openssl), and signed SAML responses built
// the way an IdP posts them, signed with xml-crypto. Mirrors the response
// builder in __tests__/lib/sso/saml-response.test.ts, with the SP's entity
// ID and ACS URL as parameters.

import { execFileSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import { SignedXml } from "xml-crypto";

export type TestIdp = { entityId: string; ssoUrl: string; keyPem: string; certPem: string; certBase64: string };

const ARMOUR = new RegExp("-{5}(BEGIN|END) CERTIFICATE-{5}", "g");

/** A new IdP key and certificate. Needs the openssl binary (present on macOS and ubuntu runners). */
export function makeTestIdp(entityId: string): TestIdp {
	const dir = mkdtempSync(join(tmpdir(), "s360-idp-"));
	try {
		const key = join(dir, "idp.key");
		const cert = join(dir, "idp.crt");
		execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=test-idp"], { stdio: "ignore" });
		const certPem = readFileSync(cert, "utf8");
		return { entityId, ssoUrl: `${entityId}/sso`, keyPem: readFileSync(key, "utf8"), certPem, certBase64: certPem.replace(ARMOUR, "").replace(/\s+/g, "") };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export type ResponseOptions = {
	idp: TestIdp;
	acsUrl: string;
	audience: string;
	inResponseTo?: string | null;
	email?: string;
	name?: string;
	issuer?: string;
	notOnOrAfter?: Date | null;
	recipient?: string | null;
	destination?: string | null;
	assertionId?: string;
	/** Another key to sign with; null for unsigned. */
	signWith?: string | null;
	tamper?: (xml: string) => string;
};

/** A base64 SAMLResponse as an IdP would post it. */
export function buildSamlResponse(opts: ResponseOptions): string {
	const now = new Date();
	const issuer = opts.issuer || opts.idp.entityId;
	const email = opts.email || "ana@acme.test";
	const notOnOrAfter = opts.notOnOrAfter === undefined ? new Date(now.getTime() + 5 * 60_000) : opts.notOnOrAfter;
	const irt = opts.inResponseTo ? ` InResponseTo="${opts.inResponseTo}"` : "";
	const window = notOnOrAfter ? ` NotBefore="${new Date(now.getTime() - 60_000).toISOString()}" NotOnOrAfter="${notOnOrAfter.toISOString()}"` : "";
	const confirmWindow = notOnOrAfter ? ` NotOnOrAfter="${notOnOrAfter.toISOString()}"` : "";
	const recipient = opts.recipient === undefined ? opts.acsUrl : opts.recipient;
	const recipientAttr = recipient ? ` Recipient="${recipient}"` : "";
	const destination = opts.destination === undefined ? opts.acsUrl : opts.destination;
	const destinationAttr = destination ? ` Destination="${destination}"` : "";
	const assertionId = opts.assertionId || `_a${randomUUID().replace(/-/g, "")}`;
	const assertion =
		`<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${assertionId}" Version="2.0" IssueInstant="${now.toISOString()}">` +
		`<saml:Issuer>${issuer}</saml:Issuer>` +
		`<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID>` +
		`<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData${irt}${confirmWindow}${recipientAttr}/></saml:SubjectConfirmation></saml:Subject>` +
		`<saml:Conditions${window}><saml:AudienceRestriction><saml:Audience>${opts.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
		`<saml:AuthnStatement AuthnInstant="${now.toISOString()}" SessionIndex="_s1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
		`<saml:AttributeStatement>` +
		`<saml:Attribute Name="email"><saml:AttributeValue>${email}</saml:AttributeValue></saml:Attribute>` +
		`<saml:Attribute Name="name"><saml:AttributeValue>${opts.name || "Ana Lima"}</saml:AttributeValue></saml:Attribute>` +
		`</saml:AttributeStatement></saml:Assertion>`;
	let xml =
		`<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_r${randomUUID().replace(/-/g, "")}" Version="2.0" IssueInstant="${now.toISOString()}"${destinationAttr}${irt}>` +
		`<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${issuer}</saml:Issuer>` +
		`<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
		assertion +
		`</samlp:Response>`;
	const key = opts.signWith === undefined ? opts.idp.keyPem : opts.signWith;
	if (key) {
		const sig = new SignedXml({
			privateKey: key,
			canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
			signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
		});
		sig.addReference({
			xpath: "//*[local-name(.)='Assertion']",
			transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", "http://www.w3.org/2001/10/xml-exc-c14n#"],
			digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
		});
		sig.computeSignature(xml, { location: { reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: "after" } });
		xml = sig.getSignedXml();
	}
	if (opts.tamper) xml = opts.tamper(xml);
	return Buffer.from(xml).toString("base64");
}
