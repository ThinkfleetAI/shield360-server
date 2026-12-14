/**
 * @jest-environment node
 */

// SHIELD: customer portal — who can reach what, and self-service licences.
//
// Isolation: customer A gets a 404 for customer B's deployments, licences and
// tickets; a member cannot manage people; a SaaS session (even an org owner
// with "*") cannot call portal APIs and a portal session cannot call the super
// admin portal APIs; only a platform administrator in the cloud can.
//
// Licences: bound to the install's deployment id, clamped to the entitlement,
// refused past maxDeployments or once the entitlement has ended, recorded in
// the issued-licence ledger with the portal links, and verifiable by
// lib/licensing/verify.ts. The licence string is never audited.

import { createPortalDb, portalRequest, seedCustomer, seedEntitlement, seedPortalUser } from "../../../../../test-support/portal";

jest.mock("bcrypt-ts", () => jest.requireActual("../../../../../node_modules/bcrypt-ts/dist/node.cjs"));
jest.mock("@/lib/licensing/keys", () => {
	const { generateKeyPairSync } = jest.requireActual("crypto");
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		LICENSE_PUBLIC_KEYS: { "2026-09": publicKey.export({ type: "spki", format: "der" }).toString("base64") },
		REVOKED_LICENSE_IDS: new Set<string>(),
		__testPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	};
});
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

import * as Deployments from "@/app/api/portal/deployments/route";
import * as Archive from "@/app/api/portal/deployments/[id]/archive/route";
import * as Licenses from "@/app/api/portal/deployments/[id]/licenses/route";
import * as License from "@/app/api/portal/licenses/[id]/route";
import * as Tickets from "@/app/api/portal/tickets/route";
import * as Ticket from "@/app/api/portal/tickets/[id]/route";
import * as TicketMessages from "@/app/api/portal/tickets/[id]/messages/route";
import * as Team from "@/app/api/portal/team/route";
import * as TeamMember from "@/app/api/portal/team/[id]/route";
import * as Me from "@/app/api/portal/me/route";
import * as AdminCustomers from "@/app/api/admin/portal/customers/route";
import * as AdminCustomer from "@/app/api/admin/portal/customers/[id]/route";
import * as AdminEntitlement from "@/app/api/admin/portal/customers/[id]/entitlement/route";
import * as AdminUsers from "@/app/api/admin/portal/customers/[id]/users/route";
import * as AdminTickets from "@/app/api/admin/portal/tickets/route";
import * as AdminTicket from "@/app/api/admin/portal/tickets/[id]/route";
import { createPortalSession } from "@/lib/portal/session";
import { clampToEntitlement } from "@/lib/portal/entitlement";
import { verifyLicense } from "@/lib/licensing/verify";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";
import { getCurrentUser } from "@/lib/session";

const { __testPem: TEST_PEM, LICENSE_PUBLIC_KEYS: TEST_KEYS } = require("@/lib/licensing/keys");
const saved = { ...process.env };
// Route contexts differ in their params; any keeps one helper for all of them.
const ctx = (params: Record<string, string>): any => ({ params });
const DEPLOYMENT_A = "s360d_AAAAAAAAAAAAAAAAAAAA";
const DEPLOYMENT_B = "s360d_BBBBBBBBBBBBBBBBBBBB";

let A: { customer: Record<string, any>; owner: Record<string, any>; member: Record<string, any>; ownerCookie: string; memberCookie: string };
let B: { customer: Record<string, any>; owner: Record<string, any>; ownerCookie: string };

const cookieFor = async (userId: string) => `shield360_portal=${await createPortalSession(userId)}`;

async function register(cookie: string, deploymentId: string, name = "Prod") {
	const res = await Deployments.POST(portalRequest("/api/portal/deployments", { body: { deploymentId, name }, cookie }));
	return { res, body: await res.json() };
}

beforeEach(async () => {
	fake.reset();
	jest.clearAllMocks();
	setLimiter(new MemoryLimiter());
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_PORTAL_HOST = "portal.shield360.test";
	process.env.SHIELD360_PLATFORM_ADMINS = "ops@shield360.test";
	process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u-admin";
	process.env.SHIELD360_LICENSE_SIGNING_KEY = TEST_PEM;
	delete process.env.SHIELD360_LICENSE_SIGNING_KID;
	process.env.NEXTAUTH_SECRET = "test-secret-for-encryption";
	(getCurrentUser as jest.Mock).mockResolvedValue(null);

	const ca = seedCustomer(fake, { name: "Acme", slug: "acme" });
	seedEntitlement(fake, ca.id);
	const ownerA = seedPortalUser(fake, ca.id, { role: "owner" });
	const memberA = seedPortalUser(fake, ca.id, { role: "member" });
	A = { customer: ca, owner: ownerA, member: memberA, ownerCookie: await cookieFor(ownerA.id), memberCookie: await cookieFor(memberA.id) };
	const cb = seedCustomer(fake, { name: "Beta", slug: "beta" });
	seedEntitlement(fake, cb.id);
	const ownerB = seedPortalUser(fake, cb.id, { role: "owner" });
	B = { customer: cb, owner: ownerB, ownerCookie: await cookieFor(ownerB.id) };
});
afterAll(() => {
	process.env = saved;
});

describe("customer isolation", () => {
	it("hides one customer's deployments, licenses and tickets from another (404)", async () => {
		const { body: dep } = await register(B.ownerCookie, DEPLOYMENT_B);
		const issued = await (await Licenses.POST(portalRequest(`/api/portal/deployments/${dep.data.id}/licenses`, { body: {}, cookie: B.ownerCookie }), ctx({ id: dep.data.id }))).json();
		const ticket = await (await Tickets.POST(portalRequest("/api/portal/tickets", { body: { subject: "Help", body: "Please", deploymentId: dep.data.id }, cookie: B.ownerCookie }))).json();

		const asA = A.ownerCookie;
		expect((await Licenses.GET(portalRequest(`/api/portal/deployments/${dep.data.id}/licenses`, { cookie: asA }), ctx({ id: dep.data.id }))).status).toBe(404);
		expect((await Licenses.POST(portalRequest(`/api/portal/deployments/${dep.data.id}/licenses`, { body: {}, cookie: asA }), ctx({ id: dep.data.id }))).status).toBe(404);
		expect((await Archive.POST(portalRequest(`/api/portal/deployments/${dep.data.id}/archive`, { method: "POST", cookie: asA }), ctx({ id: dep.data.id }))).status).toBe(404);
		expect((await License.GET(portalRequest(`/api/portal/licenses/${issued.data.license.id}`, { cookie: asA }), ctx({ id: issued.data.license.id }))).status).toBe(404);
		expect((await Ticket.GET(portalRequest(`/api/portal/tickets/${ticket.data.id}`, { cookie: asA }), ctx({ id: ticket.data.id }))).status).toBe(404);
		expect((await Ticket.PATCH(portalRequest(`/api/portal/tickets/${ticket.data.id}`, { method: "PATCH", body: { open: false }, cookie: asA }), ctx({ id: ticket.data.id }))).status).toBe(404);
		expect((await TicketMessages.POST(portalRequest(`/api/portal/tickets/${ticket.data.id}/messages`, { body: { body: "hi" }, cookie: asA }), ctx({ id: ticket.data.id }))).status).toBe(404);
		expect((await TeamMember.PATCH(portalRequest(`/api/portal/team/${B.owner.id}`, { method: "PATCH", body: { status: "disabled" }, cookie: asA }), ctx({ id: B.owner.id }))).status).toBe(404);
		// Nor can A attach B's deployment to its own ticket.
		expect((await Tickets.POST(portalRequest("/api/portal/tickets", { body: { subject: "x", body: "y", deploymentId: dep.data.id }, cookie: asA }))).status).toBe(400);

		const listA = await (await Deployments.GET(portalRequest("/api/portal/deployments", { cookie: asA }))).json();
		expect(listA.data).toEqual([]);
		const ticketsA = await (await Tickets.GET(portalRequest("/api/portal/tickets", { cookie: asA }))).json();
		expect(ticketsA.data).toEqual([]);
		const teamA = await (await Team.GET(portalRequest("/api/portal/team", { cookie: asA }))).json();
		expect(teamA.data.map((u: { id: string }) => u.id).sort()).toEqual([A.owner.id, A.member.id].sort());
		expect(B.owner.status).toBe("active");
	});

	it("lets a member do everything but manage people", async () => {
		const invite = await Team.POST(portalRequest("/api/portal/team", { body: { email: "x@acme.test", role: "member" }, cookie: A.memberCookie }));
		expect(invite.status).toBe(403);
		expect((await TeamMember.PATCH(portalRequest(`/api/portal/team/${A.owner.id}`, { method: "PATCH", body: { role: "member" }, cookie: A.memberCookie }), ctx({ id: A.owner.id }))).status).toBe(403);
		expect((await register(A.memberCookie, DEPLOYMENT_A)).res.status).toBe(201);
		expect(fake.tables.portalUser.some((u) => u.email === "x@acme.test")).toBe(false);
	});

	it("lets an owner invite (link emailed, never returned) and manage people, but never the last owner or themself", async () => {
		const invite = await Team.POST(portalRequest("/api/portal/team", { body: { email: "New@Acme.test", role: "member" }, cookie: A.ownerCookie }));
		expect(invite.status).toBe(201);
		const body = await invite.json();
		expect(JSON.stringify(body)).not.toMatch(/token=|inviteLink/);
		expect((await TeamMember.PATCH(portalRequest(`/api/portal/team/${A.owner.id}`, { method: "PATCH", body: { role: "member" }, cookie: A.ownerCookie }), ctx({ id: A.owner.id }))).status).toBe(409);
		expect((await TeamMember.PATCH(portalRequest(`/api/portal/team/${A.member.id}`, { method: "PATCH", body: { status: "disabled" }, cookie: A.ownerCookie }), ctx({ id: A.member.id }))).status).toBe(200);
		// Disabling signs the person out at once.
		expect((await Me.GET(portalRequest("/api/portal/me", { cookie: A.memberCookie }))).status).toBe(401);
		// An address with an account at another customer cannot be invited.
		expect((await Team.POST(portalRequest("/api/portal/team", { body: { email: B.owner.email }, cookie: A.ownerCookie }))).status).toBe(409);
	});

	it("refuses a SaaS session, even an organization owner with every permission", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-owner", email: "owner@org.test", role: "owner", permissions: ["*"] });
		for (const res of [
			await Me.GET(portalRequest("/api/portal/me")),
			await Deployments.GET(portalRequest("/api/portal/deployments")),
			await register("", DEPLOYMENT_A).then((r) => r.res),
			await Tickets.GET(portalRequest("/api/portal/tickets")),
			await Team.GET(portalRequest("/api/portal/team")),
		]) {
			expect(res.status).toBe(401);
		}
	});

	it("does not answer on another host, even with a valid portal cookie", async () => {
		const res = await Me.GET(portalRequest("/api/portal/me", { cookie: A.ownerCookie, host: "app.shield360.test" }));
		expect(res.status).toBe(404);
	});

	it("keeps the super admin portal APIs from portal sessions, org owners, and outside the cloud", async () => {
		const id = A.customer.id;
		const calls = () => [
			AdminCustomers.GET(),
			AdminCustomers.POST(portalRequest("/api/admin/portal/customers", { body: { name: "X", slug: "x-co" }, cookie: A.ownerCookie })),
			AdminCustomer.GET(portalRequest(`/api/admin/portal/customers/${id}`), ctx({ id })),
			AdminCustomer.PATCH(portalRequest(`/api/admin/portal/customers/${id}`, { method: "PATCH", body: { status: "suspended" } }), ctx({ id })),
			AdminEntitlement.POST(portalRequest(`/api/admin/portal/customers/${id}/entitlement`, { body: {} }), ctx({ id })),
			AdminUsers.POST(portalRequest(`/api/admin/portal/customers/${id}/users`, { body: { email: "a@b.test" } }), ctx({ id })),
			AdminTickets.GET(portalRequest("/api/admin/portal/tickets")),
			AdminTicket.GET(portalRequest("/api/admin/portal/tickets/t1"), ctx({ id: "t1" })),
		];
		// A portal session is not a SaaS session.
		expect((await Promise.all(calls())).map((r) => r.status)).toEqual(Array(8).fill(401));
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-owner", email: "owner@org.test", role: "owner", permissions: ["*"] });
		expect((await Promise.all(calls())).map((r) => r.status)).toEqual(Array(8).fill(403));
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-admin", email: "ops@shield360.test" });
		process.env.SHIELD360_EDITION = "enterprise";
		expect((await Promise.all(calls())).map((r) => r.status)).toEqual(Array(8).fill(404));
		expect(A.customer.status).toBe("active");
		expect(fake.tables.portalCustomer).toHaveLength(2);
	});

	it("answers malformed JSON with a 400 on every portal mutation", async () => {
		const raw = (path: string, method = "POST") => portalRequest(path, { method, rawBody: "{oops", cookie: A.ownerCookie });
		expect((await Deployments.POST(raw("/api/portal/deployments"))).status).toBe(400);
		expect((await Tickets.POST(raw("/api/portal/tickets"))).status).toBe(400);
		expect((await Team.POST(raw("/api/portal/team"))).status).toBe(400);
		const { body: dep } = await register(A.ownerCookie, DEPLOYMENT_A);
		expect((await Licenses.POST(raw(`/api/portal/deployments/${dep.data.id}/licenses`), ctx({ id: dep.data.id }))).status).toBe(400);
	});
});

describe("self-service licenses", () => {
	const decode = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));

	it("issues a base license bound to the deployment, on the entitlement's terms, that verifies", async () => {
		const { body: dep } = await register(A.ownerCookie, DEPLOYMENT_A);
		const res = await Licenses.POST(
			portalRequest(`/api/portal/deployments/${dep.data.id}/licenses`, { body: { seats: 5000, modules: ["finance", "security"], features: ["sso", "made-up"] }, cookie: A.memberCookie }),
			ctx({ id: dep.data.id })
		);
		expect(res.status).toBe(201);
		const { data } = await res.json();
		const payload = decode(data.token);
		expect(payload.v).toBe(1);
		expect(payload.kind).toBeUndefined();
		expect(payload.deploymentId).toBe(DEPLOYMENT_A);
		expect(payload.customer).toEqual({ name: "Acme", id: "acme" });
		// Clamped: seats to the entitlement's 100, modules to those granted, features too.
		expect(payload.seats).toBe(100);
		expect(payload.modules).toEqual([{ id: "finance", seats: 40 }]);
		expect(payload.features).toEqual(["sso"]);
		expect(payload.graceDays).toBe(30);
		const entitlement = fake.tables.portalEntitlement.find((e) => e.customerId === A.customer.id) as Record<string, any>;
		expect(payload.expiresAt).toBe(entitlement.endsAt.toISOString());

		const verified = verifyLicense(data.token, { keys: TEST_KEYS, deploymentId: DEPLOYMENT_A });
		expect(verified.ok).toBe(true);
		expect(verifyLicense(data.token, { keys: TEST_KEYS, deploymentId: DEPLOYMENT_B })).toMatchObject({ ok: false, reason: "deployment_mismatch" });

		const row = fake.tables.issuedLicense[0];
		expect(row.portalCustomerId).toBe(A.customer.id);
		expect(row.portalDeploymentId).toBe(dep.data.id);
		expect(row.issuedByUserId).toBe(A.member.id);
		expect(row.token).not.toBe(data.token);
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(data.token);

		// Downloadable again, by its customer.
		const again = await (await License.GET(portalRequest(`/api/portal/licenses/${row.id}`, { cookie: A.ownerCookie }), ctx({ id: row.id }))).json();
		expect(again.data.token).toBe(data.token);
		const history = await (await Licenses.GET(portalRequest(`/api/portal/deployments/${dep.data.id}/licenses`, { cookie: A.ownerCookie }), ctx({ id: dep.data.id }))).json();
		expect(history.data).toHaveLength(1);
		expect(JSON.stringify(history.data)).not.toContain(data.token);
	});

	it("carries the entitlement's collector limit into the license, and omits it when there is none", async () => {
		const { body: dep } = await register(A.ownerCookie, DEPLOYMENT_A);
		const generate = async () => {
			const res = await Licenses.POST(portalRequest(`/api/portal/deployments/${dep.data.id}/licenses`, { body: {}, cookie: A.ownerCookie }), ctx({ id: dep.data.id }));
			expect(res.status).toBe(201);
			return (await res.json()).data.token as string;
		};
		const without = decode(await generate());
		expect(without).not.toHaveProperty("collectors");
		expect(fake.tables.issuedLicense[0].collectors).toBeNull();

		const entitlement = fake.tables.portalEntitlement.find((e) => e.customerId === A.customer.id) as Record<string, any>;
		entitlement.maxCollectors = 25;
		const token = await generate();
		expect(decode(token).collectors).toBe(25);
		expect(verifyLicense(token, { keys: TEST_KEYS, deploymentId: DEPLOYMENT_A })).toMatchObject({ ok: true });
		expect(fake.tables.issuedLicense.find((row) => row.collectors === 25)).toBeDefined();
		// The overview shows it.
		const me = await (await Me.GET(portalRequest("/api/portal/me", { cookie: A.memberCookie }))).json();
		expect(me.data.entitlement.maxCollectors).toBe(25);
	});

	it("never grants every module: with nothing asked, it lists the entitled ones", () => {
		const terms = clampToEntitlement({ modules: [{ id: "compliance" }], seats: 10, endsAt: new Date("2030-01-01T00:00:00Z"), features: [] });
		expect(terms?.modules).toEqual([{ id: "compliance" }]);
		expect(clampToEntitlement({ modules: [], seats: 10, endsAt: new Date(), features: [] })).toBeNull();
	});

	it("refuses registering beyond maxDeployments, and generating once the limit was cut below what is registered", async () => {
		expect((await register(A.ownerCookie, DEPLOYMENT_A, "One")).res.status).toBe(201);
		const second = await register(A.ownerCookie, "s360d_CCCCCCCCCCCCCCCCCCCC", "Two");
		expect(second.res.status).toBe(201);
		expect((await register(A.ownerCookie, "s360d_DDDDDDDDDDDDDDDDDDDD", "Three")).res.status).toBe(409);
		expect((await register(A.ownerCookie, DEPLOYMENT_A, "Dup")).res.status).toBe(409);

		const entitlement = fake.tables.portalEntitlement.find((e) => e.customerId === A.customer.id) as Record<string, any>;
		entitlement.maxDeployments = 1;
		const refused = await Licenses.POST(portalRequest(`/api/portal/deployments/${second.body.data.id}/licenses`, { body: {}, cookie: A.ownerCookie }), ctx({ id: second.body.data.id }));
		expect(refused.status).toBe(409);
		// Archiving frees the slot.
		await Archive.POST(portalRequest(`/api/portal/deployments/${second.body.data.id}/archive`, { method: "POST", cookie: A.ownerCookie }), ctx({ id: second.body.data.id }));
		const deployments = await (await Deployments.GET(portalRequest("/api/portal/deployments", { cookie: A.ownerCookie }))).json();
		const first = deployments.data.find((d: { deploymentId: string }) => d.deploymentId === DEPLOYMENT_A);
		expect((await Licenses.POST(portalRequest(`/api/portal/deployments/${first.id}/licenses`, { body: {}, cookie: A.ownerCookie }), ctx({ id: first.id }))).status).toBe(201);
		// An archived deployment gets no licence.
		expect((await Licenses.POST(portalRequest(`/api/portal/deployments/${second.body.data.id}/licenses`, { body: {}, cookie: A.ownerCookie }), ctx({ id: second.body.data.id }))).status).toBe(409);
	});

	it("refuses with an expired or missing entitlement", async () => {
		const { body: dep } = await register(A.ownerCookie, DEPLOYMENT_A);
		const entitlement = fake.tables.portalEntitlement.find((e) => e.customerId === A.customer.id) as Record<string, any>;
		entitlement.endsAt = new Date(Date.now() - 1000);
		expect((await Licenses.POST(portalRequest(`/api/portal/deployments/${dep.data.id}/licenses`, { body: {}, cookie: A.ownerCookie }), ctx({ id: dep.data.id }))).status).toBe(403);
		expect((await register(A.ownerCookie, "s360d_EEEEEEEEEEEEEEEEEEEE")).res.status).toBe(403);
		entitlement.endsAt = new Date(Date.now() + 1e9);
		entitlement.supersededAt = new Date();
		expect((await Licenses.POST(portalRequest(`/api/portal/deployments/${dep.data.id}/licenses`, { body: {}, cookie: A.ownerCookie }), ctx({ id: dep.data.id }))).status).toBe(403);
		expect(fake.tables.issuedLicense).toHaveLength(0);
	});

	it("validates the deployment id", async () => {
		for (const bad of ["", "s360d_short", "has space", "x".repeat(200), "../etc"]) {
			expect([bad, (await register(A.ownerCookie, bad)).res.status]).toEqual([bad, 400]);
		}
		expect((await register(A.ownerCookie, "acme-prod-1")).res.status).toBe(201);
	});
});

describe("super admin portal side", () => {
	beforeEach(() => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-admin", email: "ops@shield360.test" });
	});

	it("creates a customer, sets an entitlement (superseding the old), and invites an owner", async () => {
		const created = await AdminCustomers.POST(portalRequest("/api/admin/portal/customers", { body: { name: "Gamma Ltd", slug: "gamma" } }));
		expect(created.status).toBe(201);
		const { data: customer } = await created.json();
		expect((await AdminCustomers.POST(portalRequest("/api/admin/portal/customers", { body: { name: "Again", slug: "gamma" } }))).status).toBe(409);

		const terms = { modules: [{ id: "security", seats: 10 }], seats: 25, endsAt: "2099-12-31", maxDeployments: 3, features: ["sso"], registryAccess: true };
		expect((await AdminEntitlement.POST(portalRequest(`/api/admin/portal/customers/${customer.id}/entitlement`, { body: terms }), ctx({ id: customer.id }))).status).toBe(201);
		expect((await AdminEntitlement.POST(portalRequest(`/api/admin/portal/customers/${customer.id}/entitlement`, { body: { ...terms, seats: 30 } }), ctx({ id: customer.id }))).status).toBe(201);
		const rows = fake.tables.portalEntitlement.filter((e) => e.customerId === customer.id);
		expect(rows).toHaveLength(2);
		expect(rows.filter((e) => e.supersededAt === null)).toHaveLength(1);
		expect((await AdminEntitlement.POST(portalRequest(`/api/admin/portal/customers/${customer.id}/entitlement`, { body: { ...terms, modules: [] } }), ctx({ id: customer.id }))).status).toBe(400);
		expect((await AdminEntitlement.POST(portalRequest(`/api/admin/portal/customers/${customer.id}/entitlement`, { rawBody: "{" }), ctx({ id: customer.id }))).status).toBe(400);

		const invite = await AdminUsers.POST(portalRequest(`/api/admin/portal/customers/${customer.id}/users`, { body: { email: "boss@gamma.test", role: "owner" } }), ctx({ id: customer.id }));
		expect(invite.status).toBe(201);
		expect(fake.tables.portalUser.find((u) => u.email === "boss@gamma.test")).toMatchObject({ status: "invited", role: "owner", customerId: customer.id });
		const detail = await (await AdminCustomer.GET(portalRequest(`/api/admin/portal/customers/${customer.id}`), ctx({ id: customer.id }))).json();
		expect(detail.data.entitlement.seats).toBe(30);
		expect(detail.data.entitlementHistory).toHaveLength(2);
		expect(JSON.stringify(mockAudit.mock.calls)).not.toMatch(/token=/);
	});

	it("sets an optional collector limit: a whole number of at least 1, or empty for none", async () => {
		const id = A.customer.id;
		const terms = { modules: [{ id: "security" }], seats: 25, endsAt: "2099-12-31", maxDeployments: 3 };
		const set = (extra: Record<string, unknown>) => AdminEntitlement.POST(portalRequest(`/api/admin/portal/customers/${id}/entitlement`, { body: { ...terms, ...extra } }), ctx({ id }));
		for (const bad of [0, -1, 2.5, "10", true, [], 10_000_001]) {
			expect([bad, (await set({ maxCollectors: bad })).status]).toEqual([bad, 400]);
		}
		const res = await set({ maxCollectors: 40 });
		expect(res.status).toBe(201);
		expect((await res.json()).data.maxCollectors).toBe(40);
		expect(fake.tables.portalEntitlement.find((e) => e.customerId === id && e.supersededAt === null)?.maxCollectors).toBe(40);
		expect(JSON.stringify(mockAudit.mock.calls)).toContain('"maxCollectors":40');
		for (const none of [null, "", undefined]) {
			const cleared = await set(none === undefined ? {} : { maxCollectors: none });
			expect(cleared.status).toBe(201);
			expect((await cleared.json()).data.maxCollectors).toBeNull();
		}
	});

	// SHIELD: trial entitlements — at most 45 days, and their licences are trials.
	it("sets a trial entitlement of at most 45 days, whose self-service licenses are marked trials", async () => {
		const id = A.customer.id;
		const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
		const terms = { modules: [{ id: "developer" }, { id: "finance" }, { id: "compliance" }, { id: "security" }], seats: 1000, maxDeployments: 1, trial: true };
		const set = (extra: Record<string, unknown>) => AdminEntitlement.POST(portalRequest(`/api/admin/portal/customers/${id}/entitlement`, { body: { ...terms, ...extra } }), ctx({ id }));
		expect((await set({ endsAt: day(60) })).status).toBe(400);
		expect((await set({ endsAt: day(30), trial: "yes" })).status).toBe(400);
		const res = await set({ endsAt: day(30) });
		expect(res.status).toBe(201);
		expect((await res.json()).data.trial).toBe(true);
		expect(JSON.stringify(mockAudit.mock.calls)).toContain('"trial":true');

		(getCurrentUser as jest.Mock).mockResolvedValue(null);
		const { body: dep } = await register(A.ownerCookie, DEPLOYMENT_A);
		const generated = await Licenses.POST(portalRequest(`/api/portal/deployments/${dep.data.id}/licenses`, { body: {}, cookie: A.ownerCookie }), ctx({ id: dep.data.id }));
		expect(generated.status).toBe(201);
		const { data } = await generated.json();
		const payload = JSON.parse(Buffer.from(data.token.split(".")[1], "base64url").toString("utf8"));
		expect(payload).toMatchObject({ v: 1, trial: true, graceDays: 7 });
		expect(data.license.trial).toBe(true);
		expect(verifyLicense(data.token, { keys: TEST_KEYS, deploymentId: DEPLOYMENT_A })).toMatchObject({ ok: true, payload: { trial: true } });
		const me = await (await Me.GET(portalRequest("/api/portal/me", { cookie: A.ownerCookie }))).json();
		expect(me.data.entitlement.trial).toBe(true);
	});

	it("suspending a customer signs its people out", async () => {
		expect((await Me.GET(portalRequest("/api/portal/me", { cookie: A.ownerCookie }))).status).toBe(200);
		const res = await AdminCustomer.PATCH(portalRequest(`/api/admin/portal/customers/${A.customer.id}`, { method: "PATCH", body: { status: "suspended" } }), ctx({ id: A.customer.id }));
		expect(res.status).toBe(200);
		expect((await Me.GET(portalRequest("/api/portal/me", { cookie: A.ownerCookie }))).status).toBe(401);
		expect((await AdminCustomer.PATCH(portalRequest(`/api/admin/portal/customers/${A.customer.id}`, { method: "PATCH", body: { slug: "new" } }), ctx({ id: A.customer.id }))).status).toBe(400);
	});
});
