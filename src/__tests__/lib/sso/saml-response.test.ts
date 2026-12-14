/**
 * @jest-environment node
 *
 * SHIELD: SAML — what a response must pass before anybody is signed in. Each
 * case builds a real response, signed (or not) with xml-crypto, and runs it
 * through @node-saml/node-saml as the ACS does: signature, audience, issuer,
 * validity window, InResponseTo (per organisation), IdP-initiated toggle,
 * recipient and replay.
 */
import { generateKeyPairSync, randomUUID } from "crypto";
import { SignedXml } from "xml-crypto";

type Row = Record<string, any>;
const store = { requests: [] as Row[], assertions: [] as Row[], codes: [] as Row[] };

const matches = (row: Row, where: Row) =>
	Object.entries(where).every(([key, value]) => {
		if (value && typeof value === "object" && !(value instanceof Date)) {
			if ("gt" in value) return row[key] > value.gt;
			if ("lt" in value) return row[key] < value.lt;
		}
		return row[key] === value;
	});

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		samlRequest: {
			create: jest.fn(async ({ data }: { data: Row }) => {
				store.requests.push(data);
				return data;
			}),
			findFirst: jest.fn(async ({ where }: { where: Row }) => store.requests.find((r) => matches(r, where)) || null),
			deleteMany: jest.fn(async ({ where }: { where: Row }) => {
				const before = store.requests.length;
				store.requests = store.requests.filter((r) => !matches(r, where));
				return { count: before - store.requests.length };
			}),
		},
		samlAssertion: {
			create: jest.fn(async ({ data }: { data: Row }) => {
				if (store.assertions.some((a) => a.organisationId === data.organisationId && a.assertionId === data.assertionId)) {
					throw new Error("Unique constraint failed");
				}
				store.assertions.push(data);
				return data;
			}),
			deleteMany: jest.fn(async () => ({ count: 0 })),
		},
		samlLoginCode: {
			create: jest.fn(async ({ data }: { data: Row }) => {
				store.codes.push(data);
				return data;
			}),
			delete: jest.fn(async ({ where }: { where: Row }) => {
				const i = store.codes.findIndex((c) => c.codeHash === where.codeHash);
				if (i < 0) throw new Error("Record not found");
				return store.codes.splice(i, 1)[0];
			}),
			deleteMany: jest.fn(async () => ({ count: 0 })),
		},
	},
}));

import { authorizeUrl, issueLoginCode, redeemLoginCode, SamlError, validateSamlResponse, type SamlContext } from "@/lib/sso/saml/service";
import { serviceProviderUrls } from "@/lib/sso/settings";

const ORIGIN = "https://app.shield360.test";
const IDP = "https://idp.acme.test/saml";
const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (k: typeof idpKeys) => ({
	priv: k.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	pub: k.publicKey.export({ type: "spki", format: "pem" }).toString(),
});
const IDP_KEY = pem(idpKeys);
const OTHER_KEY = pem(otherKeys);

const ctx = (overrides: Partial<SamlContext> = {}): SamlContext => ({
	organisationId: "org-acme",
	idpEntityId: IDP,
	idpSsoUrl: `${IDP}/sso`,
	idpCertificates: [IDP_KEY.pub],
	allowIdpInitiated: false,
	emailAttribute: "email",
	nameAttribute: "name",
	groupsAttribute: "groups",
	roleMap: {},
	syncRolesOnLogin: true,
	...overrides,
});

type Build = {
	organisationId?: string;
	inResponseTo?: string | null;
	audience?: string;
	issuer?: string;
	notOnOrAfter?: Date | null;
	recipient?: string;
	email?: string;
	assertionId?: string;
	signWith?: string | null;
	tamper?: (xml: string) => string;
};

function build(opts: Build = {}): string {
	const org = opts.organisationId || "org-acme";
	const sp = serviceProviderUrls(org, ORIGIN);
	const now = new Date();
	const notOnOrAfter = opts.notOnOrAfter === undefined ? new Date(now.getTime() + 5 * 60_000) : opts.notOnOrAfter;
	const irt = opts.inResponseTo ? ` InResponseTo="${opts.inResponseTo}"` : "";
	const window = notOnOrAfter ? ` NotBefore="${new Date(now.getTime() - 60_000).toISOString()}" NotOnOrAfter="${notOnOrAfter.toISOString()}"` : "";
	const confirmWindow = notOnOrAfter ? ` NotOnOrAfter="${notOnOrAfter.toISOString()}"` : "";
	const assertionId = opts.assertionId || `_a${randomUUID().replace(/-/g, "")}`;
	const assertion =
		`<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${assertionId}" Version="2.0" IssueInstant="${now.toISOString()}">` +
		`<saml:Issuer>${opts.issuer || IDP}</saml:Issuer>` +
		`<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${opts.email || "ana@acme.test"}</saml:NameID>` +
		`<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData${irt}${confirmWindow} Recipient="${opts.recipient || sp.acsUrl}"/></saml:SubjectConfirmation></saml:Subject>` +
		`<saml:Conditions${window}><saml:AudienceRestriction><saml:Audience>${opts.audience || sp.entityId}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
		`<saml:AuthnStatement AuthnInstant="${now.toISOString()}" SessionIndex="_s1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
		`<saml:AttributeStatement>` +
		`<saml:Attribute Name="email"><saml:AttributeValue>${opts.email || "ana@acme.test"}</saml:AttributeValue></saml:Attribute>` +
		`<saml:Attribute Name="name"><saml:AttributeValue>Ana Lima</saml:AttributeValue></saml:Attribute>` +
		`<saml:Attribute Name="groups"><saml:AttributeValue>Security</saml:AttributeValue><saml:AttributeValue>Engineering</saml:AttributeValue></saml:Attribute>` +
		`</saml:AttributeStatement></saml:Assertion>`;
	let xml =
		`<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_r${randomUUID().replace(/-/g, "")}" Version="2.0" IssueInstant="${now.toISOString()}" Destination="${sp.acsUrl}"${irt}>` +
		`<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${opts.issuer || IDP}</saml:Issuer>` +
		`<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
		assertion +
		`</samlp:Response>`;
	const key = opts.signWith === undefined ? IDP_KEY.priv : opts.signWith;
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
		sig.computeSignature(xml, {
			location: { reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: "after" },
		});
		xml = sig.getSignedXml();
	}
	if (opts.tamper) xml = opts.tamper(xml);
	return Buffer.from(xml).toString("base64");
}

/** Starts an SP-initiated sign-in and returns the request ID it recorded. */
async function startSignIn(context: SamlContext): Promise<string> {
	await authorizeUrl(context, "/home");
	return store.requests[store.requests.length - 1].id;
}

async function reason(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
		return "accepted";
	} catch (error) {
		return error instanceof SamlError ? error.reason : `unexpected: ${String(error)}`;
	}
}

beforeAll(() => {
	process.env.NEXTAUTH_URL = ORIGIN;
});

beforeEach(() => {
	store.requests = [];
	store.assertions = [];
	store.codes = [];
});

describe("SP-initiated sign-in", () => {
	it("accepts a signed response to an outstanding request and reads email, name and groups", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		const identity = await validateSamlResponse(c, build({ inResponseTo: id }));
		expect(identity).toMatchObject({ email: "ana@acme.test", name: "Ana Lima", groups: ["Security", "Engineering"], idpInitiated: false });
	});

	it("refuses an unsigned assertion", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: id, signWith: null })))).toBe("invalid_response");
	});

	it("refuses an assertion signed by a key the organization did not configure", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: id, signWith: OTHER_KEY.priv })))).toBe("invalid_response");
	});

	it("refuses a signed assertion altered after signing", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		const tampered = build({ inResponseTo: id, tamper: (xml) => xml.replace("<saml:AttributeValue>Security</saml:AttributeValue>", "<saml:AttributeValue>Owners</saml:AttributeValue>") });
		expect(await reason(validateSamlResponse(c, tampered))).toBe("invalid_response");
	});

	it("refuses an assertion addressed to another organization's audience", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		const audience = serviceProviderUrls("org-other", ORIGIN).entityId;
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: id, audience })))).toBe("invalid_response");
	});

	it("refuses an assertion from another issuer", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: id, issuer: "https://evil.test/idp" })))).toBe("invalid_response");
	});

	it("refuses an expired assertion (NotOnOrAfter in the past)", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: id, notOnOrAfter: new Date(Date.now() - 5 * 60_000) })))).toBe("invalid_response");
	});

	it("refuses an assertion with no NotOnOrAfter at all", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: id, notOnOrAfter: null })))).toBe("invalid_response");
	});

	it("refuses an InResponseTo this organization never sent", async () => {
		const c = ctx();
		await startSignIn(c);
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: "_never-sent" })))).toBe("invalid_response");
	});

	it("refuses a request ID another organization sent", async () => {
		const other = ctx({ organisationId: "org-other" });
		const id = await startSignIn(other);
		expect(await reason(validateSamlResponse(ctx(), build({ inResponseTo: id })))).toBe("invalid_response");
	});

	it("refuses a response confirmed for another ACS URL", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		const recipient = serviceProviderUrls("org-other", ORIGIN).acsUrl;
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: id, recipient })))).toBe("invalid_response");
	});

	it("refuses a second, unsigned assertion wrapped around a signed one", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		const wrapped = build({
			inResponseTo: id,
			tamper: (xml) =>
				xml.replace(
					"</samlp:Response>",
					`<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_evil" Version="2.0" IssueInstant="${new Date().toISOString()}"><saml:Issuer>${IDP}</saml:Issuer><saml:Subject><saml:NameID>ceo@acme.test</saml:NameID></saml:Subject></saml:Assertion></samlp:Response>`
				),
		});
		expect(await reason(validateSamlResponse(c, wrapped))).toBe("invalid_response");
	});

	it("uses each request once", async () => {
		const c = ctx();
		const id = await startSignIn(c);
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: id })))).toBe("accepted");
		expect(await reason(validateSamlResponse(c, build({ inResponseTo: id })))).toBe("invalid_response");
	});
});

describe("IdP-initiated sign-in", () => {
	it("is refused while the organization has not allowed it", async () => {
		expect(await reason(validateSamlResponse(ctx(), build({ inResponseTo: null })))).toBe("idp_initiated_disabled");
	});

	it("is accepted once when allowed, and a replay of the same assertion is refused", async () => {
		const c = ctx({ allowIdpInitiated: true });
		const response = build({ inResponseTo: null, assertionId: "_replayed" });
		const identity = await validateSamlResponse(c, response);
		expect(identity.idpInitiated).toBe(true);
		expect(await reason(validateSamlResponse(c, response))).toBe("replayed");
	});

	it("still refuses an unsigned assertion", async () => {
		expect(await reason(validateSamlResponse(ctx({ allowIdpInitiated: true }), build({ inResponseTo: null, signWith: null })))).toBe("invalid_response");
	});
});

describe("login codes", () => {
	it("are stored hashed, redeemed once, and refused once expired", async () => {
		const code = await issueLoginCode("org-acme", "user-1");
		expect(store.codes[0].codeHash).not.toContain(code);
		expect(JSON.stringify(store.codes)).not.toContain(code);
		expect(await redeemLoginCode(code)).toEqual({ userId: "user-1", organisationId: "org-acme" });
		expect(await redeemLoginCode(code)).toBeNull();

		const late = await issueLoginCode("org-acme", "user-1");
		store.codes[0].expiresAt = new Date(Date.now() - 1);
		expect(await redeemLoginCode(late)).toBeNull();
	});

	it("refuses anything that is not a code", async () => {
		expect(await redeemLoginCode(undefined)).toBeNull();
		expect(await redeemLoginCode("short")).toBeNull();
		expect(await redeemLoginCode({ code: "x" })).toBeNull();
	});
});
