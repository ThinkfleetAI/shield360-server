/**
 * @jest-environment node
 */

// SHIELD: customer portal — "Request access" from the public sign-in page.
//
// Public side: one uniform answer whether stored, caught by the honeypot,
// rate limited (per IP and per address) or repeated; length limits; nothing
// but a request row is ever created; every super admin is emailed (transport
// mocked), with the visitor's text flattened and escaped.
//
// Super admin side: platform administrators only (an organisation owner with
// "*" gets a 403, a portal session a 401, outside the cloud a 404); approval
// invites through the existing invite path (team.ts invitePortalUser) into a
// new or existing customer; decline; a decided request cannot be decided
// again; every decision is audited without the invite link.

import { createPortalDb, portalRequest, seedCustomer, seedPortalUser } from "../../../../../test-support/portal";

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
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
// The real invite path, watched: approval must go through it.
jest.mock("@/lib/portal/team", () => {
	const actual = jest.requireActual("@/lib/portal/team");
	return { ...actual, invitePortalUser: jest.fn((...args: unknown[]) => actual.invitePortalUser(...args)) };
});

import { POST as requestAccess } from "@/app/api/portal/auth/request-access/route";
import * as AdminRequests from "@/app/api/admin/portal/access-requests/route";
import * as AdminRequest from "@/app/api/admin/portal/access-requests/[id]/route";
import * as Team from "@/lib/portal/team";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";
import { getCurrentUser } from "@/lib/session";
import * as m from "@/constants/messages/en";

const saved = { ...process.env };
const ctx = (params: Record<string, string>): any => ({ params });
const VALID = { name: "Ada Lovelace", email: "Ada@Prospect.test", company: "Prospect Ltd", message: "We want to evaluate Shield360." };

const ask = (body: unknown, headers: Record<string, string> = {}) => requestAccess(portalRequest("/api/portal/auth/request-access", { body, headers }));
const askFrom = (ip: string, body: unknown) => ask(body, { "x-forwarded-for": ip });
const decide = (id: string, body: unknown) => AdminRequest.POST(portalRequest(`/api/admin/portal/access-requests/${id}`, { body, host: "app.shield360.test" }), ctx({ id }));
const asAdmin = () => (getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-admin", email: "ops@shield360.test" });
const asOrgOwner = () => (getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-owner", email: "owner@org.test", role: "owner", permissions: ["*"] });

beforeEach(() => {
	fake.reset();
	jest.clearAllMocks();
	setLimiter(new MemoryLimiter());
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_PORTAL_HOST = "portal.shield360.test";
	process.env.SHIELD360_PLATFORM_ADMINS = "ops@shield360.test, support@shield360.test";
	process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u-admin";
	process.env.NEXTAUTH_URL = "https://app.shield360.test";
	process.env.NEXTAUTH_SECRET = "test-secret-for-encryption";
	(getCurrentUser as jest.Mock).mockResolvedValue(null);
});
afterAll(() => {
	process.env = saved;
});

describe("the public form", () => {
	it("stores a pending request, creates no account, and emails every super admin", async () => {
		const res = await askFrom("203.0.113.7", VALID);
		expect(res.status).toBe(200);
		expect(res.headers.get("cache-control")).toContain("no-store");
		expect(fake.tables.portalAccessRequest).toHaveLength(1);
		expect(fake.tables.portalAccessRequest[0]).toMatchObject({ name: "Ada Lovelace", email: "ada@prospect.test", company: "Prospect Ltd", status: "pending", createdIp: "203.0.113.7" });
		expect(fake.tables.portalUser).toHaveLength(0);
		expect(fake.tables.portalCustomer).toHaveLength(0);
		expect(fake.tables.portalLoginToken).toHaveLength(0);
		expect(mockSend).toHaveBeenCalledTimes(1);
		const mail = mockSend.mock.calls[0][0];
		expect(mail.to.sort()).toEqual(["ops@shield360.test", "support@shield360.test"]);
		expect(mail.subject).toBe(m.PORTAL_EMAIL_ACCESS_REQUEST_SUBJECT("Ada Lovelace", "Prospect Ltd"));
		expect(mail.text).toContain("https://app.shield360.test/settings/super-admin/portal-customers?tab=requests");
		expect(mail.text).toContain("We want to evaluate Shield360.");
	});

	it("flattens and escapes what the visitor typed in the staff email", async () => {
		await ask({ ...VALID, name: "Eve\r\nBcc: all@x.test", company: "<script>alert(1)</script>" });
		const mail = mockSend.mock.calls[0][0];
		expect(mail.subject).not.toMatch(/[\r\n]/);
		expect(mail.html).not.toContain("<script>");
		expect(mail.html).toContain("&lt;script&gt;");
	});

	it("gives the same answer when stored, caught by the honeypot, repeated, or rate limited", async () => {
		const bodies: string[] = [];
		const record = async (res: Response) => {
			expect(res.status).toBe(200);
			bodies.push(JSON.stringify(await res.json()));
		};
		await record(await ask(VALID));
		await record(await ask({ ...VALID, email: "bot@spam.test", website: "https://spam.test" }));
		await record(await ask(VALID)); // a repeat while pending
		for (let i = 0; i < 5; i += 1) await record(await ask(VALID)); // over the per-address limit
		expect(new Set(bodies).size).toBe(1);
		// Only the first was stored and emailed.
		expect(fake.tables.portalAccessRequest).toHaveLength(1);
		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(fake.tables.portalAccessRequest.some((row) => row.email === "bot@spam.test")).toBe(false);
	});

	it("drops a honeypot submission without storing, emailing or spending the limit", async () => {
		for (let i = 0; i < 20; i += 1) expect((await ask({ ...VALID, website: "x" })).status).toBe(200);
		expect(fake.tables.portalAccessRequest).toHaveLength(0);
		expect(mockSend).not.toHaveBeenCalled();
		expect((await ask(VALID)).status).toBe(200);
		expect(fake.tables.portalAccessRequest).toHaveLength(1);
	});

	it("rate limits per address", async () => {
		// Declined requests do not block a new one, so only the limiter stops the fourth.
		for (let i = 0; i < 3; i += 1) {
			await askFrom(`198.51.100.${i}`, VALID);
			fake.tables.portalAccessRequest.forEach((row) => (row.status = "declined"));
		}
		await askFrom("198.51.100.99", VALID);
		expect(fake.tables.portalAccessRequest).toHaveLength(3);
	});

	it("rate limits per IP across addresses", async () => {
		for (let i = 0; i < 12; i += 1) expect((await askFrom("192.0.2.1", { ...VALID, email: `p${i}@prospect.test` })).status).toBe(200);
		expect(fake.tables.portalAccessRequest).toHaveLength(10);
		expect(mockSend).toHaveBeenCalledTimes(10);
		// Another IP is unaffected.
		await askFrom("192.0.2.2", { ...VALID, email: "other@prospect.test" });
		expect(fake.tables.portalAccessRequest).toHaveLength(11);
	});

	it("enforces length limits and required fields with a 400, storing nothing", async () => {
		const cases: [Record<string, unknown>, string][] = [
			[{ ...VALID, name: "" }, m.PORTAL_REQUEST_INVALID_NAME],
			[{ ...VALID, name: "n".repeat(121) }, m.PORTAL_REQUEST_INVALID_NAME],
			[{ ...VALID, email: "not-an-email" }, m.PORTAL_INVALID_EMAIL],
			[{ ...VALID, email: `${"a".repeat(250)}@x.test` }, m.PORTAL_INVALID_EMAIL],
			[{ ...VALID, company: "  " }, m.PORTAL_REQUEST_INVALID_COMPANY],
			[{ ...VALID, company: "c".repeat(201) }, m.PORTAL_REQUEST_INVALID_COMPANY],
			[{ ...VALID, message: "x".repeat(2001) }, m.PORTAL_REQUEST_INVALID_MESSAGE],
			[{ ...VALID, message: 42 }, m.PORTAL_REQUEST_INVALID_MESSAGE],
		];
		for (const [body, err] of cases) {
			const res = await ask(body);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ err });
		}
		expect((await ask({ ...VALID, name: "n".repeat(120), company: "c".repeat(200), message: "x".repeat(2000) })).status).toBe(200);
		expect(fake.tables.portalAccessRequest).toHaveLength(1);
	});

	it("answers malformed JSON with a 400, and is not there off the portal host", async () => {
		expect((await requestAccess(portalRequest("/api/portal/auth/request-access", { rawBody: "{oops" }))).status).toBe(400);
		expect((await requestAccess(portalRequest("/api/portal/auth/request-access", { body: VALID, host: "app.shield360.test" }))).status).toBe(404);
		process.env.SHIELD360_EDITION = "enterprise";
		expect((await ask(VALID)).status).toBe(404);
		expect(fake.tables.portalAccessRequest).toHaveLength(0);
	});
});

describe("super admin decisions", () => {
	const pending = async (body: Record<string, unknown> = VALID) => {
		await ask(body);
		return fake.tables.portalAccessRequest[fake.tables.portalAccessRequest.length - 1];
	};

	it("is for platform administrators only: 401 without a SaaS session, 403 for an org owner with *, 404 outside the cloud", async () => {
		const row = await pending();
		const customer = seedCustomer(fake);
		const calls = () => [
			AdminRequests.GET(portalRequest("/api/admin/portal/access-requests", { host: "app.shield360.test" })),
			decide(row.id, { action: "decline" }),
			decide(row.id, { action: "approve", customerId: customer.id }),
		];
		expect((await Promise.all(calls())).map((r) => r.status)).toEqual([401, 401, 401]);
		asOrgOwner();
		expect((await Promise.all(calls())).map((r) => r.status)).toEqual([403, 403, 403]);
		asAdmin();
		process.env.SHIELD360_EDITION = "enterprise";
		expect((await Promise.all(calls())).map((r) => r.status)).toEqual([404, 404, 404]);
		expect(row.status).toBe("pending");
		expect(fake.tables.portalUser).toHaveLength(0);
		expect(fake.tables.portalLoginToken).toHaveLength(0);
	});

	it("lists pending requests by default, and all on request", async () => {
		asAdmin();
		const first = await pending();
		await pending({ ...VALID, email: "bob@other.test", name: "Bob" });
		first.status = "declined";
		const list = await (await AdminRequests.GET(portalRequest("/api/admin/portal/access-requests", { host: "app.shield360.test" }))).json();
		expect(list.data.map((r: { email: string }) => r.email)).toEqual(["bob@other.test"]);
		const all = await (await AdminRequests.GET(portalRequest("/api/admin/portal/access-requests?status=all", { host: "app.shield360.test" }))).json();
		expect(all.data).toHaveLength(2);
		expect(JSON.stringify(all.data)).not.toContain("createdIp");
		expect((await AdminRequests.GET(portalRequest("/api/admin/portal/access-requests?status=bogus", { host: "app.shield360.test" }))).status).toBe(400);
	});

	it("approves into a new customer, inviting the requester as owner through the existing invite path", async () => {
		asAdmin();
		const invite = Team.invitePortalUser as jest.Mock;
		const row = await pending();
		mockSend.mockClear();
		const res = await decide(row.id, { action: "approve", newCustomer: { name: "Prospect Ltd", slug: "prospect" } });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.emailed).toBe(true);
		expect(JSON.stringify(body)).not.toMatch(/token=|inviteLink/);

		expect(invite).toHaveBeenCalledTimes(1);
		const customer = fake.tables.portalCustomer.find((c) => c.slug === "prospect") as Record<string, any>;
		expect(customer).toMatchObject({ name: "Prospect Ltd", createdByUserId: "u-admin" });
		expect(invite.mock.calls[0][0]).toMatchObject({ id: customer.id });
		expect(invite.mock.calls[0][1]).toEqual({ email: "ada@prospect.test", name: "Ada Lovelace", role: "owner" });
		const user = fake.tables.portalUser.find((u) => u.email === "ada@prospect.test");
		expect(user).toMatchObject({ customerId: customer.id, role: "owner", status: "invited" });
		expect(fake.tables.portalLoginToken.filter((t) => t.purpose === "invite")).toHaveLength(1);
		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend.mock.calls[0][0].to).toEqual(["ada@prospect.test"]);

		expect(row).toMatchObject({ status: "approved", customerId: customer.id, decidedByUserId: "u-admin" });
		expect(row.decidedAt).toBeInstanceOf(Date);
		const actions = mockAudit.mock.calls.map((call) => (call[0] as { action: string }).action);
		expect(actions).toEqual(expect.arrayContaining(["portal.customer.create", "portal.access_request.approve"]));
		expect(JSON.stringify(mockAudit.mock.calls)).not.toMatch(/token=|ada@prospect\.test/);
	});

	it("approves into an existing customer chosen from the list, as the role chosen", async () => {
		asAdmin();
		const customer = seedCustomer(fake, { name: "Acme", slug: "acme" });
		const row = await pending();
		const res = await decide(row.id, { action: "approve", customerId: customer.id, role: "member" });
		expect(res.status).toBe(200);
		expect(fake.tables.portalCustomer).toHaveLength(1);
		expect(fake.tables.portalUser.find((u) => u.email === "ada@prospect.test")).toMatchObject({ customerId: customer.id, role: "member", status: "invited" });
		expect(row).toMatchObject({ status: "approved", customerId: customer.id });
	});

	it("answers the invite link when email could not be sent, never auditing it", async () => {
		asAdmin();
		const customer = seedCustomer(fake);
		const row = await pending();
		mockSend.mockRejectedValueOnce(new Error("SES down"));
		const res = await decide(row.id, { action: "approve", customerId: customer.id });
		const body = await res.json();
		expect(body.data.emailed).toBe(false);
		expect(body.data.inviteLink).toMatch(/^https:\/\/portal\.shield360\.test\/accept-invite\?token=/);
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(body.data.inviteLink);
	});

	it("declines without creating anything, and audits it", async () => {
		asAdmin();
		const row = await pending();
		const res = await decide(row.id, { action: "decline" });
		expect(res.status).toBe(200);
		expect((await res.json()).data.request.status).toBe("declined");
		expect(row).toMatchObject({ status: "declined", decidedByUserId: "u-admin" });
		expect(fake.tables.portalUser).toHaveLength(0);
		expect(fake.tables.portalCustomer).toHaveLength(0);
		expect(mockAudit.mock.calls.map((call) => (call[0] as { action: string }).action)).toContain("portal.access_request.decline");
	});

	it("refuses to decide a request twice (409)", async () => {
		asAdmin();
		const customer = seedCustomer(fake);
		const row = await pending();
		expect((await decide(row.id, { action: "decline" })).status).toBe(200);
		expect((await decide(row.id, { action: "approve", customerId: customer.id })).status).toBe(409);
		expect((await decide(row.id, { action: "decline" })).status).toBe(409);
		expect(fake.tables.portalUser).toHaveLength(0);
	});

	it("keeps the request pending when the approval cannot go through", async () => {
		asAdmin();
		const other = seedCustomer(fake, { slug: "taken" });
		seedPortalUser(fake, other.id, { email: "ada@prospect.test" });
		const row = await pending();
		// The address already has an account at another customer.
		expect((await decide(row.id, { action: "approve", newCustomer: { name: "Prospect", slug: "prospect" } })).status).toBe(409);
		expect(fake.tables.portalCustomer.some((c) => c.slug === "prospect")).toBe(false);
		expect((await decide(row.id, { action: "approve", customerId: seedCustomer(fake).id })).status).toBe(409);
		// A taken slug, an unknown customer.
		fake.tables.portalUser.splice(0);
		expect((await decide(row.id, { action: "approve", newCustomer: { name: "Prospect", slug: "taken" } })).status).toBe(409);
		expect((await decide(row.id, { action: "approve", customerId: "nosuch" })).status).toBe(404);
		expect(row).toMatchObject({ status: "pending", decidedByUserId: null, decidedAt: null });
	});

	it("validates the decision, the id, and the body", async () => {
		asAdmin();
		const row = await pending();
		for (const body of [{}, { action: "maybe" }, { action: "approve" }, { action: "approve", customerId: "../x" }, { action: "approve", newCustomer: { name: "X", slug: "Bad Slug" } }, { action: "approve", customerId: "c1", role: "admin" }]) {
			expect([body, (await decide(row.id, body)).status]).toEqual([body, 400]);
		}
		expect((await AdminRequest.POST(portalRequest(`/api/admin/portal/access-requests/${row.id}`, { rawBody: "{", host: "app.shield360.test" }), ctx({ id: row.id }))).status).toBe(400);
		expect((await decide("../etc", { action: "decline" })).status).toBe(404);
		expect((await decide("nosuch", { action: "decline" })).status).toBe(404);
		expect(row.status).toBe("pending");
	});
});
