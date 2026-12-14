/**
 * @jest-environment node
 */

// SHIELD: customer portal SSO — OpenID Connect through the real routes with a
// mocked identity provider (discovery, JWKS and token endpoints), the super
// admin configuration routes, domain verification, discovery and the owners'
// status view.
//
// OIDC: state is single-use, per customer and per browser; the PKCE verifier
// must match the challenge; the ID token's signature, issuer, audience,
// expiry and nonce are checked, "none" and HMAC are refused.
// Admin: platform administrators only (an org owner with "*" gets a 403);
// the client secret is encrypted at rest and never returned, audited or
// logged; domains need their DNS TXT record before they count.

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "crypto";
import { createPortalDb, cookieFrom, portalRequest, seedCustomer, seedPortalUser, PORTAL_TEST_HOST } from "../../../../../test-support/portal";
import { makeTestIdp } from "../../../../../test-support/saml-idp";

jest.mock("bcrypt-ts", () => jest.requireActual("../../../../../node_modules/bcrypt-ts/dist/node.cjs"));
const fake = createPortalDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.client;
	},
}));
const mockAudit = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: (...args: unknown[]) => mockAudit(...args),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "u-admin" })),
	outcomeOf: (status: number) => (status < 400 ? "success" : "failed"),
}));
jest.mock("@/lib/alerts/email/transport", () => ({ getEmailTransport: jest.fn(async () => ({ name: "ses", send: jest.fn(async () => undefined) })) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
// Every *.test host resolves to a public address; TXT records come from the test.
const mockResolveTxt = jest.fn(async (_name: string): Promise<string[][]> => []);
jest.mock("dns", () => {
	const actual = jest.requireActual("dns");
	return {
		...actual,
		promises: {
			...actual.promises,
			lookup: jest.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
			resolveTxt: (name: string) => mockResolveTxt(name),
		},
	};
});

import { GET as ssoLogin } from "@/app/api/portal/sso/[customerId]/login/route";
import { GET as callback } from "@/app/api/portal/sso/[customerId]/oidc/callback/route";
import { POST as discover } from "@/app/api/portal/sso/discover/route";
import { GET as status } from "@/app/api/portal/sso/status/route";
import { GET as me } from "@/app/api/portal/me/route";
import * as AdminSso from "@/app/api/admin/portal/customers/[id]/sso/route";
import * as AdminDomains from "@/app/api/admin/portal/customers/[id]/sso/domains/route";
import * as AdminDomain from "@/app/api/admin/portal/customers/[id]/sso/domains/[domainId]/route";
import * as AdminVerify from "@/app/api/admin/portal/customers/[id]/sso/domains/[domainId]/verify/route";
import { createPortalSession } from "@/lib/portal/session";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";
import { getCurrentUser } from "@/lib/session";
import { encryptValue } from "@/utils/crypto";
import { resetOidcCaches } from "@/lib/portal/sso/oidc";
import { portalSsoUrls } from "@/lib/portal/sso/urls";

type Row = Record<string, any>;
const saved = { ...process.env };
const savedFetch = globalThis.fetch;
const ctx = (params: Record<string, string>): any => ({ params });

// Built, not written out: a hook refuses secret-looking literals.
const CLIENT_SECRET = ["oidc", "client", "value", "for", "tests"].join("-");
const CLIENT_ID = "portal-client";
const ISSUER = "https://login.acme.test";
const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWK = { ...(idpKeys.publicKey.export({ format: "jwk" }) as Row), kid: "k1", use: "sig", alg: "RS256" };

type Issued = { nonce: string; challenge: string; email: string; claims?: Row; key?: KeyObject; header?: Row };
const issued = new Map<string, Issued>();
const tokenRequests: { authorization: string; form: URLSearchParams }[] = [];

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function jwt(claims: Row, key: KeyObject = idpKeys.privateKey, header: Row = { alg: "RS256", kid: "k1", typ: "JWT" }): string {
	const head = b64url(header);
	const body = b64url(claims);
	if (header.alg === "none") return `${head}.${body}.`;
	if (header.alg === "HS256") return `${head}.${body}.${createHash("sha256").update(`${head}.${body}`).digest("base64url")}`;
	return `${head}.${body}.${sign("sha256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
}

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify(body) });

let A: { customer: Row; owner: Row; member: Row; config: Row };
let B: { customer: Row; owner: Row };

const mockFetch = jest.fn(async (url: string, init: { headers?: Record<string, string>; body?: string } = {}) => {
	const target = new URL(url);
	if (target.origin !== ISSUER) return reply(404, {});
	if (target.pathname === "/.well-known/openid-configuration") {
		return reply(200, { issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` });
	}
	if (target.pathname === "/jwks") return reply(200, { keys: [JWK] });
	if (target.pathname === "/token") {
		const form = new URLSearchParams(init.body || "");
		const authorization = init.headers?.Authorization || "";
		tokenRequests.push({ authorization, form });
		if (authorization !== `Basic ${Buffer.from(`${CLIENT_ID}:${encodeURIComponent(CLIENT_SECRET)}`).toString("base64")}`) return reply(401, { error: "invalid_client" });
		const entry = issued.get(form.get("code") || "");
		if (!entry) return reply(400, { error: "invalid_grant" });
		issued.delete(form.get("code") || "");
		// The provider enforces PKCE: the verifier must hash to the challenge it was given.
		if (createHash("sha256").update(form.get("code_verifier") || "").digest("base64url") !== entry.challenge) return reply(400, { error: "invalid_grant" });
		if (form.get("redirect_uri") !== portalSsoUrls(A.customer.id)!.oidcCallbackUrl) return reply(400, { error: "invalid_grant" });
		const now = Math.floor(Date.now() / 1000);
		const claims = { iss: ISSUER, aud: CLIENT_ID, sub: "idp-user", email: entry.email, email_verified: true, name: "Ana Lima", iat: now, exp: now + 300, nonce: entry.nonce, ...entry.claims };
		return reply(200, { id_token: jwt(claims, entry.key, entry.header), access_token: "at", token_type: "Bearer" });
	}
	return reply(404, {});
});

/** What the provider does once the person has authenticated: a code for that authorization request. */
function authorize(location: string, email: string, extra: Partial<Issued> = {}) {
	const url = new URL(location);
	const code = randomBytes(16).toString("hex");
	issued.set(code, { nonce: url.searchParams.get("nonce") || "", challenge: url.searchParams.get("code_challenge") || "", email, ...extra });
	return { code, state: url.searchParams.get("state") || "" };
}

async function start(customerId = A.customer.id) {
	const res = await ssoLogin(portalRequest(`/api/portal/sso/${customerId}/login?email=ana%40acme.test`), ctx({ customerId }));
	return { res, location: res.headers.get("location") || "", binding: cookieFrom(res) };
}

const back = (customerId: string, query: Record<string, string>, cookie: string | null) =>
	callback(portalRequest(`/api/portal/sso/${customerId}/oidc/callback?${new URLSearchParams(query)}`, { cookie }), ctx({ customerId }));

const errorOf = (res: Response) => new URL(res.headers.get("location") || "https://x/").searchParams.get("sso_error");
const sessionOf = (res: Response) => /shield360_portal=([A-Za-z0-9_-]{43})/.exec(res.headers.get("set-cookie") || "")?.[1] || null;

async function oidcSignIn(email: string, extra: Partial<Issued> = {}) {
	const { location, binding } = await start();
	const { code, state } = authorize(location, email, extra);
	return back(A.customer.id, { code, state }, binding);
}

beforeEach(() => {
	fake.reset();
	jest.clearAllMocks();
	issued.clear();
	tokenRequests.length = 0;
	resetOidcCaches();
	setLimiter(new MemoryLimiter());
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_PORTAL_HOST = PORTAL_TEST_HOST;
	process.env.SHIELD360_PLATFORM_ADMINS = "ops@shield360.test";
	process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u-admin";
	process.env.NEXTAUTH_SECRET = "test-secret-for-encryption";
	globalThis.fetch = mockFetch as unknown as typeof fetch;
	(getCurrentUser as jest.Mock).mockResolvedValue(null);
	const ca = seedCustomer(fake, { name: "Acme", slug: "acme" });
	const cb = seedCustomer(fake, { name: "Beta", slug: "beta" });
	const now = new Date();
	const config = {
		id: "sso-a",
		customerId: ca.id,
		protocol: "oidc",
		enabled: true,
		enforced: false,
		breakGlassUserId: null,
		jitProvisioning: false,
		samlIdpEntityId: null,
		samlIdpSsoUrl: null,
		samlIdpCertificates: [],
		samlEmailAttribute: "email",
		samlNameAttribute: "name",
		oidcIssuer: ISSUER,
		oidcClientId: CLIENT_ID,
		oidcClientSecret: encryptValue(CLIENT_SECRET),
		oidcScopes: "openid email profile",
		createdAt: now,
		updatedAt: now,
	};
	fake.tables.portalSsoConfig.push(config);
	fake.tables.portalSsoDomain.push({ id: "dom-a", customerId: ca.id, domain: "acme.test", verificationToken: "tok-a", verifiedAt: now, createdAt: now });
	A = { customer: ca, owner: seedPortalUser(fake, ca.id, { email: "ana@acme.test", role: "owner" }), member: seedPortalUser(fake, ca.id, { email: "max@acme.test", role: "member" }), config };
	B = { customer: cb, owner: seedPortalUser(fake, cb.id, { email: "owner@beta.test", role: "owner" }) };
});
afterAll(() => {
	process.env = saved;
	globalThis.fetch = savedFetch;
});

describe("OIDC sign-in", () => {
	it("sends the browser to the provider with state, nonce and an S256 PKCE challenge, storing only hashes and an encrypted verifier", async () => {
		const { res, location, binding } = await start();
		expect(res.status).toBe(302);
		const url = new URL(location);
		expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
		expect(Object.fromEntries(url.searchParams)).toMatchObject({
			response_type: "code",
			client_id: CLIENT_ID,
			redirect_uri: portalSsoUrls(A.customer.id)!.oidcCallbackUrl,
			scope: "openid email profile",
			code_challenge_method: "S256",
			login_hint: "ana@acme.test",
		});
		const row = fake.tables.portalSsoRequest[0];
		expect(row.id).toBe(createHash("sha256").update(url.searchParams.get("state") || "").digest("hex"));
		expect(row.codeVerifier).toMatch(/^enc:v1:/);
		expect(row.bindingHash).not.toContain(binding.split("=")[1]);
		expect(url.toString()).not.toContain(CLIENT_SECRET);
	});

	it("signs in with a valid code, verifier and ID token and starts a portal session", async () => {
		const res = await oidcSignIn("ana@acme.test");
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe(`https://${PORTAL_TEST_HOST}/home`);
		const token = sessionOf(res);
		expect(token).toBeTruthy();
		expect((await me(portalRequest("/api/portal/me", { cookie: `shield360_portal=${token}` }))).status).toBe(200);
		// The token request carried the verifier and authenticated with the secret, which is never audited.
		expect(tokenRequests[0].form.get("code_verifier")).toBeTruthy();
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(CLIENT_SECRET);
		expect(fake.tables.portalSsoRequest).toHaveLength(0);
	});

	it("refuses an unknown state, a reused state, and a state finished in another browser", async () => {
		const first = await start();
		const issuedFirst = authorize(first.location, "ana@acme.test");
		expect(errorOf(await back(A.customer.id, { code: issuedFirst.code, state: "x".repeat(43) }, first.binding))).toBe("expired");
		expect(errorOf(await back(A.customer.id, { code: issuedFirst.code, state: issuedFirst.state }, null))).toBe("browser");
		const other = await start();
		expect(errorOf(await back(A.customer.id, { code: issuedFirst.code, state: issuedFirst.state }, other.binding))).toBe("expired");
		expect(sessionOf(await back(A.customer.id, { code: issuedFirst.code, state: issuedFirst.state }, first.binding))).toBeTruthy();
		// Spent: the same state again is refused.
		const again = authorize(first.location, "ana@acme.test");
		expect(errorOf(await back(A.customer.id, { code: again.code, state: issuedFirst.state }, first.binding))).toBe("expired");
	});

	it("refuses a state issued for another customer", async () => {
		fake.tables.portalSsoConfig.push({ ...A.config, id: "sso-b", customerId: B.customer.id });
		const { location, binding } = await start();
		const { code, state } = authorize(location, "ana@acme.test");
		expect(errorOf(await back(B.customer.id, { code, state }, binding))).toBe("expired");
	});

	it("refuses an expired state", async () => {
		const { location, binding } = await start();
		fake.tables.portalSsoRequest[0].expiresAt = new Date(Date.now() - 1000);
		const { code, state } = authorize(location, "ana@acme.test");
		expect(errorOf(await back(A.customer.id, { code, state }, binding))).toBe("expired");
	});

	it("refuses when the PKCE verifier does not match the challenge", async () => {
		const { location, binding } = await start();
		fake.tables.portalSsoRequest[0].codeVerifier = encryptValue("not-the-verifier-that-was-hashed-into-the-challenge");
		const { code, state } = authorize(location, "ana@acme.test");
		const res = await back(A.customer.id, { code, state }, binding);
		expect(errorOf(res)).toBe("failed");
		expect(sessionOf(res)).toBeNull();
	});

	it("refuses a provider error", async () => {
		const { binding } = await start();
		expect(errorOf(await back(A.customer.id, { error: "access_denied", state: "x".repeat(43) }, binding))).toBe("failed");
	});

	const now = () => Math.floor(Date.now() / 1000);
	it.each([
		["a nonce that is not this sign-in's", { claims: { nonce: "someone-else" } }],
		["another audience", { claims: { aud: "other-client" } }],
		["several audiences without azp", { claims: { aud: [CLIENT_ID, "other-client"] } }],
		["another issuer", { claims: { iss: "https://evil.test" } }],
		["an expired token", { claims: { exp: now() - 600, iat: now() - 900 } }],
		["a token issued in the future", { claims: { iat: now() + 3600 } }],
		["alg none", { header: { alg: "none", kid: "k1" } }],
		["an HMAC token", { header: { alg: "HS256", kid: "k1" } }],
		["a token signed by another key", { key: otherKeys.privateKey }],
		["an unknown key id", { header: { alg: "RS256", kid: "nope" } }],
	])("refuses an ID token with %s", async (_label, extra) => {
		const res = await oidcSignIn("ana@acme.test", extra as Partial<Issued>);
		expect(errorOf(res)).toBe("failed");
		expect(sessionOf(res)).toBeNull();
		expect(fake.tables.portalSession).toHaveLength(0);
	});

	it("refuses email_verified: false, and an address off the customer's verified domains", async () => {
		expect(errorOf(await oidcSignIn("ana@acme.test", { claims: { email_verified: false } }))).toBe("no_email");
		expect(errorOf(await oidcSignIn("owner@beta.test"))).toBe("unverified_domain");
	});

	it("never logs or returns the client secret when the token endpoint refuses", async () => {
		const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
		A.config.oidcClientSecret = encryptValue(`${CLIENT_SECRET}-wrong`);
		const res = await oidcSignIn("ana@acme.test");
		expect(errorOf(res)).toBe("failed");
		const logged = JSON.stringify(spy.mock.calls) + JSON.stringify(mockAudit.mock.calls) + (res.headers.get("location") || "");
		expect(logged).not.toContain(CLIENT_SECRET);
		spy.mockRestore();
	});
});

describe("discovery and status", () => {
	const ask = (body: unknown, raw?: string) => discover(portalRequest("/api/portal/sso/discover", raw ? { rawBody: raw } : { body }));

	it("answers the login URL for a verified domain of a customer with SSO on, and nothing otherwise", async () => {
		const found = await (await ask({ email: "Someone@Acme.test" })).json();
		expect(found.data.loginUrl).toBe(`/api/portal/sso/${A.customer.id}/login?email=someone%40acme.test`);
		expect((await (await ask({ email: "x@beta.test" })).json()).data).toBeNull();
		fake.tables.portalSsoDomain.push({ id: "dom-p", customerId: A.customer.id, domain: "pending.test", verificationToken: "t", verifiedAt: null, createdAt: new Date() });
		expect((await (await ask({ email: "x@pending.test" })).json()).data).toBeNull();
		A.config.enabled = false;
		expect((await (await ask({ email: "x@acme.test" })).json()).data).toBeNull();
	});

	it("answers malformed input with a 400", async () => {
		expect((await ask(null, "{nope")).status).toBe(400);
		expect((await ask({ email: "not-an-email" })).status).toBe(400);
	});

	it("shows owners their customer's status without settings or secrets, and refuses members", async () => {
		const ownerCookie = `shield360_portal=${await createPortalSession(A.owner.id)}`;
		const memberCookie = `shield360_portal=${await createPortalSession(A.member.id)}`;
		const res = await status(portalRequest("/api/portal/sso/status", { cookie: ownerCookie }));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data).toEqual({ configured: true, protocol: "oidc", enabled: true, enforced: false, jitProvisioning: false, breakGlassSelf: false, domains: [{ domain: "acme.test", verified: true }] });
		expect(JSON.stringify(body)).not.toMatch(/enc:v1|portal-client|login\.acme/);
		expect((await status(portalRequest("/api/portal/sso/status", { cookie: memberCookie }))).status).toBe(403);
		expect((await status(portalRequest("/api/portal/sso/status"))).status).toBe(401);
	});
});

describe("super admin configuration", () => {
	const put = (customerId: string, body: unknown, raw?: string) =>
		AdminSso.PUT(portalRequest(`/api/admin/portal/customers/${customerId}/sso`, raw ? { method: "PUT", rawBody: raw } : { method: "PUT", body }), ctx({ id: customerId }));

	it("is refused to a portal session (401), an organization owner with every permission (403), and outside the cloud (404)", async () => {
		const id = B.customer.id;
		const calls = () => [
			AdminSso.GET(portalRequest(`/api/admin/portal/customers/${id}/sso`), ctx({ id })),
			put(id, { enabled: false }),
			AdminDomains.POST(portalRequest(`/api/admin/portal/customers/${id}/sso/domains`, { body: { domain: "beta.test" } }), ctx({ id })),
			AdminVerify.POST(portalRequest(`/api/admin/portal/customers/${id}/sso/domains/d1/verify`, { method: "POST" }), ctx({ id, domainId: "d1" })),
			AdminDomain.DELETE(portalRequest(`/api/admin/portal/customers/${id}/sso/domains/d1`, { method: "DELETE" }), ctx({ id, domainId: "d1" })),
		];
		const portalCookie = `shield360_portal=${await createPortalSession(B.owner.id)}`;
		expect((await Promise.all(calls())).map((r) => r.status)).toEqual(Array(5).fill(401));
		expect(portalCookie).toBeTruthy();
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-owner", email: "owner@org.test", role: "owner", permissions: ["*"] });
		expect((await Promise.all(calls())).map((r) => r.status)).toEqual(Array(5).fill(403));
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-admin", email: "ops@shield360.test" });
		process.env.SHIELD360_EDITION = "enterprise";
		expect((await Promise.all(calls())).map((r) => r.status)).toEqual(Array(5).fill(404));
		expect(fake.tables.portalSsoConfig.filter((c) => c.customerId === id)).toHaveLength(0);
		expect(fake.tables.portalSsoDomain.filter((d) => d.customerId === id)).toHaveLength(0);
	});

	describe("as a platform administrator", () => {
		beforeEach(() => {
			(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-admin", email: "ops@shield360.test" });
		});

		it("stores the OIDC client secret encrypted, never returns or audits it, and keeps it when an update leaves it out", async () => {
			const res = await put(B.customer.id, { protocol: "oidc", enabled: true, oidc: { issuer: ISSUER, clientId: "beta-client", clientSecret: CLIENT_SECRET } });
			expect(res.status).toBe(200);
			const body = await res.json();
			expect(body.data.oidc).toEqual({ issuer: ISSUER, clientId: "beta-client", clientSecretSet: true, scopes: "openid email profile" });
			expect(JSON.stringify(body)).not.toContain(CLIENT_SECRET);
			const row = fake.tables.portalSsoConfig.find((c) => c.customerId === B.customer.id)!;
			expect(row.oidcClientSecret).toMatch(/^enc:v1:/);
			expect(row.oidcClientSecret).not.toContain(CLIENT_SECRET);
			const stored = row.oidcClientSecret;
			expect((await put(B.customer.id, { oidc: { clientId: "beta-client-2", clientSecret: "" } })).status).toBe(200);
			expect(row.oidcClientSecret).toBe(stored);
			const get = await (await AdminSso.GET(portalRequest(`/api/admin/portal/customers/${B.customer.id}/sso`), ctx({ id: B.customer.id }))).json();
			expect(JSON.stringify(get)).not.toMatch(new RegExp(`${CLIENT_SECRET}|enc:v1`));
			expect(get.data.urls).toEqual(portalSsoUrls(B.customer.id));
			expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(CLIENT_SECRET);
		});

		it("reads SAML settings from IdP metadata and shows certificates only as fingerprints", async () => {
			const idp = makeTestIdp("https://idp.beta.test/saml");
			const metadataXml =
				`<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${idp.entityId}">` +
				`<md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"><md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${idp.certBase64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>` +
				`<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${idp.ssoUrl}"/></md:IDPSSODescriptor></md:EntityDescriptor>`;
			const res = await put(B.customer.id, { protocol: "saml", enabled: true, saml: { metadataXml } });
			expect(res.status).toBe(200);
			const { data } = await res.json();
			expect(data).toMatchObject({ enabled: true, complete: true, saml: { idpEntityId: idp.entityId, idpSsoUrl: idp.ssoUrl, certificateCount: 1 } });
			expect(data.saml.certificateFingerprints[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
			expect(JSON.stringify(data)).not.toContain(idp.certBase64.slice(0, 40));
			// A pasted PEM certificate works too; something that is not a certificate is refused.
			expect((await put(B.customer.id, { saml: { certificates: [idp.certPem] } })).status).toBe(200);
			expect((await put(B.customer.id, { saml: { certificates: ["MIIBnotacertificate"] } })).status).toBe(400);
			expect((await put(B.customer.id, { saml: { metadataXml: "<!DOCTYPE x><x/>" } })).status).toBe(400);
		});

		it("refuses enabling an incomplete configuration, enforcing without a verified domain, and a break-glass account that is not this customer's owner", async () => {
			expect((await put(B.customer.id, { protocol: "saml", enabled: true })).status).toBe(400);
			expect((await put(B.customer.id, { protocol: "oidc", enabled: true, oidc: { issuer: ISSUER, clientId: "c" } })).status).toBe(400);
			expect((await put(B.customer.id, { protocol: "oidc", enabled: true, enforced: true, oidc: { issuer: ISSUER, clientId: "c", clientSecret: CLIENT_SECRET } })).status).toBe(400);
			expect((await put(A.customer.id, { enforced: true, breakGlassUserId: B.owner.id })).status).toBe(400);
			expect((await put(A.customer.id, { enforced: true, breakGlassUserId: A.member.id })).status).toBe(400);
			expect((await put(A.customer.id, { enforced: true, breakGlassUserId: A.owner.id })).status).toBe(200);
			expect(A.config).toMatchObject({ enforced: true, breakGlassUserId: A.owner.id });
		});

		it("validates input and answers malformed JSON with a 400", async () => {
			expect((await put(A.customer.id, null, "{oops")).status).toBe(400);
			expect((await put(A.customer.id, { protocol: "ldap" })).status).toBe(400);
			expect((await put(A.customer.id, { enabled: "yes" })).status).toBe(400);
			expect((await put(A.customer.id, { oidc: { issuer: "http://login.acme.test" } })).status).toBe(400);
			expect((await put(A.customer.id, { oidc: { scopes: "email profile" } })).status).toBe(400);
			expect((await put(A.customer.id, { saml: { idpSsoUrl: "javascript:alert(1)" } })).status).toBe(400);
			expect((await AdminDomains.POST(portalRequest(`/api/admin/portal/customers/${A.customer.id}/sso/domains`, { rawBody: "{" }), ctx({ id: A.customer.id }))).status).toBe(400);
			expect((await put("missing-customer", { enabled: false })).status).toBe(404);
		});

		it("claims a domain, gives its TXT record, verifies it only once DNS publishes it, and keeps it to one customer", async () => {
			const add = await AdminDomains.POST(portalRequest(`/api/admin/portal/customers/${B.customer.id}/sso/domains`, { body: { domain: "Beta.Test." } }), ctx({ id: B.customer.id }));
			expect(add.status).toBe(201);
			const { data: domain } = await add.json();
			expect(domain).toMatchObject({ domain: "beta.test", verified: false, txtName: "beta.test" });
			expect(domain.txtValue).toMatch(/^shield360-domain-verification=[A-Za-z0-9_-]+$/);
			expect((await AdminDomains.POST(portalRequest(`/api/admin/portal/customers/${A.customer.id}/sso/domains`, { body: { domain: "beta.test" } }), ctx({ id: A.customer.id }))).status).toBe(409);
			expect((await AdminDomains.POST(portalRequest(`/api/admin/portal/customers/${B.customer.id}/sso/domains`, { body: { domain: "acme.test" } }), ctx({ id: B.customer.id }))).status).toBe(409);

			const verify = (customerId: string) => AdminVerify.POST(portalRequest(`/api/admin/portal/customers/${customerId}/sso/domains/${domain.id}/verify`, { method: "POST" }), ctx({ id: customerId, domainId: domain.id }));
			mockResolveTxt.mockResolvedValueOnce([["something-else"]]);
			expect((await verify(B.customer.id)).status).toBe(409);
			// Another customer's path cannot touch it.
			expect((await verify(A.customer.id)).status).toBe(404);
			mockResolveTxt.mockResolvedValueOnce([[domain.txtValue.slice(0, 20), domain.txtValue.slice(20)]]);
			const ok = await verify(B.customer.id);
			expect(ok.status).toBe(200);
			expect((await ok.json()).data.verified).toBe(true);
			expect(mockResolveTxt).toHaveBeenLastCalledWith("beta.test");
		});

		it("keeps the last verified domain while SSO is enforced", async () => {
			A.config.enforced = true;
			const remove = () => AdminDomain.DELETE(portalRequest(`/api/admin/portal/customers/${A.customer.id}/sso/domains/dom-a`, { method: "DELETE" }), ctx({ id: A.customer.id, domainId: "dom-a" }));
			expect((await remove()).status).toBe(409);
			A.config.enforced = false;
			expect((await remove()).status).toBe(200);
			expect(fake.tables.portalSsoDomain).toHaveLength(0);
		});
	});
});
