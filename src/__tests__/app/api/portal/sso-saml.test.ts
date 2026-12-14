/**
 * @jest-environment node
 */

// SHIELD: customer portal SSO — SAML sign-in through the real routes, with a
// generated test IdP key and certificate per customer. A signed response to
// an outstanding request, from the same browser, for an address on one of
// the customer's verified domains, starts a portal session; a bad signature,
// another audience, recipient or destination, an expired or replayed
// assertion, another browser, another customer's IdP, an unverified domain,
// a disabled person or a suspended customer are refused. Just-in-time
// provisioning admits newcomers on verified domains only, as members.
// Enforcement refuses password, sign-in links and resets (except the
// break-glass owner). Where to land is never taken from the provider.

import { hashSync } from "bcrypt-ts";
import { createPortalDb, cookieFrom, portalRequest, seedCustomer, seedPortalUser, PORTAL_TEST_HOST } from "../../../../../test-support/portal";
import { buildSamlResponse, makeTestIdp, type TestIdp } from "../../../../../test-support/saml-idp";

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
const mockSend = jest.fn(async (_message: { to: string[]; subject: string; text: string; html: string }) => undefined);
jest.mock("@/lib/alerts/email/transport", () => ({ getEmailTransport: jest.fn(async () => ({ name: "ses", send: mockSend })) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));

import { GET as ssoLogin } from "@/app/api/portal/sso/[customerId]/login/route";
import { POST as acs } from "@/app/api/portal/sso/[customerId]/saml/acs/route";
import { GET as spMetadata } from "@/app/api/portal/sso/[customerId]/saml/metadata/route";
import { POST as login } from "@/app/api/portal/auth/login/route";
import { POST as magicLink } from "@/app/api/portal/auth/magic-link/route";
import { POST as forgot } from "@/app/api/portal/auth/forgot-password/route";
import { POST as redeem } from "@/app/api/portal/auth/redeem/route";
import { GET as me } from "@/app/api/portal/me/route";
import { createLoginToken } from "@/lib/portal/auth";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";
import { portalSsoUrls } from "@/lib/portal/sso/urls";

const PASSWORD = ["portal", "sso", "phrase", "2026"].join("-");
const HASH = hashSync(PASSWORD, 4);
const saved = { ...process.env };
const ctx = (customerId: string): any => ({ params: { customerId } });

const idpA = makeTestIdp("https://idp.acme.test/saml");
const idpB = makeTestIdp("https://idp.beta.test/saml");

type Row = Record<string, any>;
let A: { customer: Row; owner: Row; config: Row };
let B: { customer: Row; owner: Row; config: Row };

function seedSso(customerId: string, idp: TestIdp, domain: string, overrides: Row = {}) {
	const now = new Date();
	const config = {
		id: `sso-${customerId}`,
		customerId,
		protocol: "saml",
		enabled: true,
		enforced: false,
		breakGlassUserId: null,
		jitProvisioning: false,
		samlIdpEntityId: idp.entityId,
		samlIdpSsoUrl: idp.ssoUrl,
		samlIdpCertificates: [idp.certBase64],
		samlEmailAttribute: "email",
		samlNameAttribute: "name",
		oidcIssuer: null,
		oidcClientId: null,
		oidcClientSecret: null,
		oidcScopes: "openid email profile",
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
	fake.tables.portalSsoConfig.push(config);
	fake.tables.portalSsoDomain.push({ id: `dom-${customerId}`, customerId, domain, verificationToken: "tok", verifiedAt: now, createdAt: now });
	return config;
}

/** Starts a sign-in as a browser would: the IdP redirect, the request ID it recorded, the binding cookie. */
async function start(customerId: string, query = "") {
	const res = await ssoLogin(portalRequest(`/api/portal/sso/${customerId}/login${query}`), ctx(customerId));
	const requests = fake.tables.portalSsoRequest.filter((r) => r.customerId === customerId);
	return { res, requestId: requests[requests.length - 1]?.id as string, binding: cookieFrom(res) };
}

function post(customerId: string, samlResponse: string, cookie: string | null) {
	const headers: Record<string, string> = { host: PORTAL_TEST_HOST, "content-type": "application/x-www-form-urlencoded", "user-agent": "jest" };
	if (cookie) headers.cookie = cookie;
	return acs(new Request(`https://${PORTAL_TEST_HOST}/api/portal/sso/${customerId}/saml/acs`, { method: "POST", headers, body: new URLSearchParams({ SAMLResponse: samlResponse, RelayState: "https://evil.test/" }) }), ctx(customerId));
}

/** The response an IdP would post for customer A's outstanding request. */
function responseFor(customerId: string, idp: TestIdp, requestId: string, overrides: Partial<Parameters<typeof buildSamlResponse>[0]> = {}) {
	const urls = portalSsoUrls(customerId)!;
	return buildSamlResponse({ idp, acsUrl: urls.acsUrl, audience: urls.entityId, inResponseTo: requestId, ...overrides });
}

const sessionCookieOf = (res: Response) => {
	const match = /shield360_portal=([A-Za-z0-9_-]{43})/.exec(res.headers.get("set-cookie") || "");
	return match ? `shield360_portal=${match[1]}` : null;
};
const errorOf = (res: Response) => new URL(res.headers.get("location") || "https://x/").searchParams.get("sso_error");
const lastSsoAudit = () => {
	const calls = mockAudit.mock.calls.filter((call) => (call[0] as Row).action === "portal.sign_in.sso");
	return calls[calls.length - 1]?.[0] as Row | undefined;
};

/** A complete SAML sign-in for customer A as `email`. */
async function signInA(email: string, overrides: Partial<Parameters<typeof buildSamlResponse>[0]> = {}) {
	const { requestId, binding } = await start(A.customer.id);
	return post(A.customer.id, responseFor(A.customer.id, idpA, requestId, { email, ...overrides }), binding);
}

beforeEach(() => {
	fake.reset();
	jest.clearAllMocks();
	setLimiter(new MemoryLimiter());
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_PORTAL_HOST = PORTAL_TEST_HOST;
	process.env.NEXTAUTH_SECRET = "test-secret-for-encryption";
	const ca = seedCustomer(fake, { name: "Acme", slug: "acme" });
	const cb = seedCustomer(fake, { name: "Beta", slug: "beta" });
	A = { customer: ca, owner: seedPortalUser(fake, ca.id, { email: "owner@acme.test", role: "owner", passwordHash: HASH }), config: seedSso(ca.id, idpA, "acme.test") };
	B = { customer: cb, owner: seedPortalUser(fake, cb.id, { email: "owner@beta.test", role: "owner", passwordHash: HASH }), config: seedSso(cb.id, idpB, "beta.test") };
});
afterAll(() => {
	process.env = saved;
});

describe("SAML sign-in", () => {
	it("redirects to the IdP with a request bound to this browser (cookie hashed server-side)", async () => {
		const { res, requestId, binding } = await start(A.customer.id);
		expect(res.status).toBe(302);
		const location = new URL(res.headers.get("location") || "");
		expect(location.origin + location.pathname).toBe(idpA.ssoUrl);
		expect(location.searchParams.get("SAMLRequest")).toBeTruthy();
		expect(location.searchParams.get("RelayState") || "").toBe("");
		const header = res.headers.get("set-cookie") || "";
		expect(header).toMatch(/^shield360_portal_sso=[A-Za-z0-9_-]{43}; Path=\/api\/portal\/sso; HttpOnly; Secure; SameSite=None; Max-Age=600$/);
		const row = fake.tables.portalSsoRequest.find((r) => r.id === requestId);
		expect(row).toMatchObject({ customerId: A.customer.id, protocol: "saml", returnTo: "/home" });
		expect(row?.bindingHash).toMatch(/^[0-9a-f]{64}$/);
		expect(row?.bindingHash).not.toContain(binding.split("=")[1]);
	});

	it("signs in an existing person with a signed response and starts a portal session", async () => {
		const res = await signInA("owner@acme.test");
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe(`https://${PORTAL_TEST_HOST}/home`);
		const cookie = sessionCookieOf(res);
		expect(cookie).toBeTruthy();
		expect(res.headers.get("set-cookie")).toContain("shield360_portal_sso=; Path=/api/portal/sso");
		const who = await me(portalRequest("/api/portal/me", { cookie }));
		expect(who.status).toBe(200);
		expect(JSON.stringify(await who.json())).toContain("owner@acme.test");
		expect(fake.tables.portalSsoRequest).toHaveLength(0);
		expect(lastSsoAudit()).toMatchObject({ outcome: "success", metadata: expect.objectContaining({ method: "saml", portalCustomerId: A.customer.id }) });
		// Nothing from the response is audited.
		expect(JSON.stringify(mockAudit.mock.calls)).not.toMatch(/SAMLResponse|Assertion|BEGIN/);
	});

	it("lands on the page the sign-in started with, and never on the provider's RelayState or an outside URL", async () => {
		const { requestId, binding } = await start(A.customer.id, "?next=/deployments");
		const res = await post(A.customer.id, responseFor(A.customer.id, idpA, requestId, { email: "owner@acme.test" }), binding);
		expect(res.headers.get("location")).toBe(`https://${PORTAL_TEST_HOST}/deployments`);
		for (const next of ["//evil.test/x", "https://evil.test/", "/\\evil.test", "/api/portal/me", "/sign-in", "/settings"]) {
			await start(A.customer.id, `?next=${encodeURIComponent(next)}`);
			expect(fake.tables.portalSsoRequest[fake.tables.portalSsoRequest.length - 1].returnTo).toBe("/home");
		}
	});

	it("serves SP metadata naming the customer's entity ID and ACS", async () => {
		const res = await spMetadata(portalRequest(`/api/portal/sso/${A.customer.id}/saml/metadata`), ctx(A.customer.id));
		expect(res.status).toBe(200);
		// The test Response polyfill keeps the body as given.
		const xml = String(typeof res.text === "function" ? await res.text() : (res as unknown as { body: string }).body);
		expect(xml).toContain(`entityID="https://${PORTAL_TEST_HOST}/api/portal/sso/${A.customer.id}/saml/metadata"`);
		expect(xml).toContain(`Location="https://${PORTAL_TEST_HOST}/api/portal/sso/${A.customer.id}/saml/acs"`);
		expect((await spMetadata(portalRequest(`/api/portal/sso/${A.customer.id}/saml/metadata`, { host: "app.shield360.test" }), ctx(A.customer.id))).status).toBe(404);
	});

	it.each([
		["an unsigned assertion", { signWith: null }],
		["an assertion signed by another key (customer B's IdP)", { signWith: idpB.keyPem }],
		["another customer's audience", { audience: "B" }],
		["another issuer", { issuer: "https://evil.test/idp" }],
		["an expired assertion", { notOnOrAfter: new Date(Date.now() - 5 * 60_000) }],
		["an assertion with no NotOnOrAfter", { notOnOrAfter: null }],
		["a Recipient for another ACS", { recipient: "B" }],
		["no Recipient at all", { recipient: null }],
		["a Destination for another ACS", { destination: "B" }],
		["a signed assertion altered after signing", { tamper: (xml: string) => xml.replace("<saml:AttributeValue>Ana Lima</saml:AttributeValue>", "<saml:AttributeValue>Mallory</saml:AttributeValue>") }],
	])("refuses %s", async (_label, raw) => {
		const otherUrls = portalSsoUrls(B.customer.id)!;
		const overrides: Row = { ...raw };
		if (overrides.audience === "B") overrides.audience = otherUrls.entityId;
		if (overrides.recipient === "B") overrides.recipient = otherUrls.acsUrl;
		if (overrides.destination === "B") overrides.destination = otherUrls.acsUrl;
		const res = await signInA("owner@acme.test", overrides);
		expect(res.status).toBe(303);
		expect(errorOf(res)).toBe("failed");
		expect(sessionCookieOf(res)).toBeNull();
		expect(fake.tables.portalSession).toHaveLength(0);
		expect(lastSsoAudit()).toMatchObject({ outcome: "denied" });
	});

	it("uses each request once: posting the same response again is refused", async () => {
		const { requestId, binding } = await start(A.customer.id);
		const response = responseFor(A.customer.id, idpA, requestId, { email: "owner@acme.test" });
		expect(sessionCookieOf(await post(A.customer.id, response, binding))).toBeTruthy();
		const again = await post(A.customer.id, response, binding);
		expect(errorOf(again)).toBe("failed");
		expect(sessionCookieOf(again)).toBeNull();
	});

	it("refuses a replayed assertion ID even against a fresh request", async () => {
		const first = await start(A.customer.id);
		expect(sessionCookieOf(await post(A.customer.id, responseFor(A.customer.id, idpA, first.requestId, { email: "owner@acme.test", assertionId: "_same" }), first.binding))).toBeTruthy();
		const second = await start(A.customer.id);
		const replay = await post(A.customer.id, responseFor(A.customer.id, idpA, second.requestId, { email: "owner@acme.test", assertionId: "_same" }), second.binding);
		expect(errorOf(replay)).toBe("failed");
		expect(lastSsoAudit()).toMatchObject({ metadata: expect.objectContaining({ reason: "replayed" }) });
	});

	it("refuses IdP-initiated responses (no InResponseTo)", async () => {
		const { binding } = await start(A.customer.id);
		const res = await post(A.customer.id, responseFor(A.customer.id, idpA, "", { email: "owner@acme.test", inResponseTo: null }), binding);
		expect(errorOf(res)).toBe("failed");
	});

	it("refuses a response finished in another browser (no or different binding cookie)", async () => {
		const { requestId } = await start(A.customer.id);
		const response = responseFor(A.customer.id, idpA, requestId, { email: "owner@acme.test" });
		expect(errorOf(await post(A.customer.id, response, null))).toBe("browser");
		const other = await start(A.customer.id);
		expect(errorOf(await post(A.customer.id, response, other.binding))).toBe("failed");
		expect(fake.tables.portalSession).toHaveLength(0);
	});

	it("answers a missing SAMLResponse with a 400", async () => {
		const res = await acs(new Request(`https://${PORTAL_TEST_HOST}/api/portal/sso/${A.customer.id}/saml/acs`, { method: "POST", headers: { host: PORTAL_TEST_HOST, "content-type": "application/x-www-form-urlencoded" }, body: "nothing=here" }), ctx(A.customer.id));
		expect(res.status).toBe(400);
	});

	it("does not exist outside the portal host", async () => {
		expect((await ssoLogin(portalRequest(`/api/portal/sso/${A.customer.id}/login`, { host: "app.shield360.test" }), ctx(A.customer.id))).status).toBe(404);
	});
});

describe("customer isolation", () => {
	it("refuses customer A's IdP posting to customer B's ACS", async () => {
		const b = await start(B.customer.id);
		// Signed by A's IdP, addressed to B: B trusts only its own certificate and issuer.
		const res = await post(B.customer.id, responseFor(B.customer.id, idpA, b.requestId, { email: "owner@beta.test", issuer: idpA.entityId }), b.binding);
		expect(errorOf(res)).toBe("failed");
		expect(fake.tables.portalSession).toHaveLength(0);
	});

	it("refuses customer A's IdP asserting an address on customer B's domain", async () => {
		const res = await signInA("owner@beta.test");
		expect(errorOf(res)).toBe("unverified_domain");
		expect(fake.tables.portalSession).toHaveLength(0);
	});

	it("refuses an account on A's domain that belongs to another customer", async () => {
		seedPortalUser(fake, B.customer.id, { email: "moved@acme.test", role: "member" });
		expect(errorOf(await signInA("moved@acme.test"))).toBe("other_customer");
	});

	it("does not let a request started for one customer be answered at another's ACS", async () => {
		const a = await start(A.customer.id);
		const res = await post(B.customer.id, responseFor(B.customer.id, idpB, a.requestId, { email: "owner@beta.test" }), a.binding);
		expect(errorOf(res)).toBe("failed");
	});
});

describe("admission", () => {
	it("refuses a newcomer when just-in-time provisioning is off", async () => {
		expect(errorOf(await signInA("new@acme.test"))).toBe("not_provisioned");
		expect(fake.tables.portalUser.find((u) => u.email === "new@acme.test")).toBeUndefined();
	});

	it("admits a newcomer on a verified domain as a member when provisioning is on", async () => {
		A.config.jitProvisioning = true;
		const res = await signInA("new@acme.test");
		expect(sessionCookieOf(res)).toBeTruthy();
		expect(fake.tables.portalUser.find((u) => u.email === "new@acme.test")).toMatchObject({ customerId: A.customer.id, role: "member", status: "active", name: "Ana Lima" });
	});

	it("never provisions on a domain that is claimed but not verified", async () => {
		A.config.jitProvisioning = true;
		fake.tables.portalSsoDomain.push({ id: "dom-pending", customerId: A.customer.id, domain: "acme-labs.test", verificationToken: "t", verifiedAt: null, createdAt: new Date() });
		expect(errorOf(await signInA("new@acme-labs.test"))).toBe("unverified_domain");
		expect(fake.tables.portalUser.find((u) => u.email === "new@acme-labs.test")).toBeUndefined();
	});

	it("activates an invited person", async () => {
		const invited = seedPortalUser(fake, A.customer.id, { email: "invitee@acme.test", role: "member", status: "invited" });
		expect(sessionCookieOf(await signInA("invitee@acme.test"))).toBeTruthy();
		expect(invited.status).toBe("active");
	});

	it("refuses a disabled person", async () => {
		seedPortalUser(fake, A.customer.id, { email: "gone@acme.test", status: "disabled" });
		expect(errorOf(await signInA("gone@acme.test"))).toBe("disabled");
	});

	it("refuses a suspended customer at the start and at the ACS", async () => {
		const { requestId, binding } = await start(A.customer.id);
		A.customer.status = "suspended";
		expect(errorOf(await post(A.customer.id, responseFor(A.customer.id, idpA, requestId, { email: "owner@acme.test" }), binding))).toBe("suspended");
		expect(errorOf((await start(A.customer.id)).res)).toBe("unavailable");
	});

	it("refuses when SSO is off for the customer", async () => {
		A.config.enabled = false;
		expect(errorOf((await start(A.customer.id)).res)).toBe("unavailable");
	});
});

describe("enforcement", () => {
	const passwordIn = (email: string, password = PASSWORD) => login(portalRequest("/api/portal/auth/login", { body: { email, password } }));

	beforeEach(() => {
		A.config.enforced = true;
	});

	it("refuses the right password with a 403 telling the person to use SSO, and the wrong one with the usual 401", async () => {
		const res = await passwordIn("owner@acme.test");
		expect(res.status).toBe(403);
		expect(res.headers.get("set-cookie")).toBeNull();
		expect((await passwordIn("owner@acme.test", "wrong-password-xx")).status).toBe(401);
		// Customer B does not enforce.
		expect((await passwordIn("owner@beta.test")).status).toBe(200);
	});

	it("sends no sign-in or reset link, and refuses an outstanding link without spending it", async () => {
		await magicLink(portalRequest("/api/portal/auth/magic-link", { body: { email: "owner@acme.test" } }));
		await forgot(portalRequest("/api/portal/auth/forgot-password", { body: { email: "owner@acme.test" } }));
		expect(mockSend).not.toHaveBeenCalled();
		const token = await createLoginToken(A.owner.id, "magic_link", null);
		const res = await redeem(portalRequest("/api/portal/auth/redeem", { body: { purpose: "magic_link", token } }));
		expect(res.status).toBe(403);
		expect(fake.tables.portalLoginToken[0].usedAt).toBeNull();
		const invite = await createLoginToken(A.owner.id, "invite", null);
		expect((await redeem(portalRequest("/api/portal/auth/redeem", { body: { purpose: "invite", token: invite } }))).status).toBe(403);
	});

	it("still signs in through SSO", async () => {
		expect(sessionCookieOf(await signInA("owner@acme.test"))).toBeTruthy();
	});

	it("lets the break-glass owner use a password and links, until they are no longer an owner", async () => {
		A.config.breakGlassUserId = A.owner.id;
		expect((await passwordIn("owner@acme.test")).status).toBe(200);
		await magicLink(portalRequest("/api/portal/auth/magic-link", { body: { email: "owner@acme.test" } }));
		expect(mockSend).toHaveBeenCalledTimes(1);
		A.owner.role = "member";
		expect((await passwordIn("owner@acme.test")).status).toBe(403);
	});

	it("does not enforce while SSO is off", async () => {
		A.config.enabled = false;
		expect((await passwordIn("owner@acme.test")).status).toBe(200);
	});
});
