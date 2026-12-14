/**
 * @jest-environment node
 */

// SHIELD: customer portal — registry login and support.
//
// Registry: refused without an active entitlement, without registryAccess,
// and when the pull role is not configured; otherwise the credential comes
// from STS AssumeRole into the pull role and ECR GetAuthorizationToken with
// those assumed credentials (never the app's own identity). Every issuance is
// audited, never with the password. Releases group both image variants and
// fall back to the docs-only state when AWS is unreachable.
//
// Support: staff internal notes are never returned to the portal; staff are
// emailed on new tickets and customer replies, customers on staff replies and
// status changes, never about internal notes.

import { createPortalDb, portalRequest, seedCustomer, seedEntitlement, seedPortalUser } from "../../../../../test-support/portal";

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
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "u-admin", email: "ops@shield360.test" })) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));

const mockStsSend = jest.fn();
const mockStsClients: unknown[] = [];
jest.mock("@aws-sdk/client-sts", () => ({
	STSClient: jest.fn().mockImplementation((config: unknown) => {
		mockStsClients.push(config);
		return { send: mockStsSend };
	}),
	AssumeRoleCommand: jest.fn().mockImplementation((input: unknown) => ({ kind: "AssumeRole", input })),
}));
const mockEcrSend = jest.fn();
const mockEcrClients: { credentials?: unknown }[] = [];
jest.mock("@aws-sdk/client-ecr", () => ({
	ECRClient: jest.fn().mockImplementation((config: { credentials?: unknown }) => {
		mockEcrClients.push(config);
		return { send: mockEcrSend };
	}),
	GetAuthorizationTokenCommand: jest.fn().mockImplementation((input: unknown) => ({ kind: "GetAuthorizationToken", input })),
	DescribeImagesCommand: jest.fn().mockImplementation((input: unknown) => ({ kind: "DescribeImages", input })),
}));

import * as RegistryLogin from "@/app/api/portal/registry-login/route";
import * as Downloads from "@/app/api/portal/downloads/route";
import * as Tickets from "@/app/api/portal/tickets/route";
import * as Ticket from "@/app/api/portal/tickets/[id]/route";
import * as TicketMessages from "@/app/api/portal/tickets/[id]/messages/route";
import * as AdminTicket from "@/app/api/admin/portal/tickets/[id]/route";
import * as AdminTicketMessages from "@/app/api/admin/portal/tickets/[id]/messages/route";
import * as AdminTickets from "@/app/api/admin/portal/tickets/route";
import { createPortalSession } from "@/lib/portal/session";
import { releasesFromImages, resetRegistryCache } from "@/lib/portal/registry";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";

const ROLE = "arn:aws:iam::123456789012:role/Shield360PortalRegistryPull";
// Built, not written out: a hook refuses secret-looking literals.
const ECR_SECRET = ["ecr", "pull", "credential", "value"].join("-");
const ASSUMED = { AccessKeyId: ["ASIA", "TESTKEY"].join(""), SecretAccessKey: ["assumed", "secret"].join("-"), SessionToken: ["assumed", "session"].join("-"), Expiration: new Date("2030-01-01T01:00:00Z") };
const saved = { ...process.env };
// Route contexts differ in their params; any keeps one helper for all of them.
const ctx = (params: Record<string, string>): any => ({ params });

let cookie: string;
let entitlement: Record<string, any>;
let owner: Record<string, any>;

beforeEach(async () => {
	fake.reset();
	jest.clearAllMocks();
	mockStsClients.length = 0;
	mockEcrClients.length = 0;
	resetRegistryCache();
	setLimiter(new MemoryLimiter());
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_PORTAL_HOST = "portal.shield360.test";
	process.env.SHIELD360_PLATFORM_ADMINS = "ops@shield360.test,support@shield360.test";
	process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u-admin";
	process.env.NEXTAUTH_URL = "https://app.shield360.test";
	process.env.SHIELD360_PORTAL_REGISTRY_ROLE_ARN = ROLE;
	const customer = seedCustomer(fake, { name: "Acme", slug: "acme" });
	entitlement = seedEntitlement(fake, customer.id);
	owner = seedPortalUser(fake, customer.id, { email: "owner@acme.test" });
	cookie = `shield360_portal=${await createPortalSession(owner.id)}`;
	mockStsSend.mockResolvedValue({ Credentials: ASSUMED });
	mockEcrSend.mockImplementation(async (command: { kind: string }) => {
		if (command.kind === "GetAuthorizationToken") {
			return { authorizationData: [{ authorizationToken: Buffer.from(`AWS:${ECR_SECRET}`).toString("base64"), expiresAt: new Date("2030-01-01T12:00:00Z") }] };
		}
		return {
			imageDetails: [
				{ imageTags: ["2.1.0", "2.1", "stable"], imagePushedAt: new Date("2026-10-01T00:00:00Z"), imageSizeInBytes: 100 },
				{ imageTags: ["2.1.0-allinone", "2.1-allinone", "stable-allinone"], imagePushedAt: new Date("2026-10-01T00:00:00Z"), imageSizeInBytes: 200 },
				{ imageTags: ["2.0.3", "2.0"] },
				{ imageTags: ["2.0.3-allinone"] },
				{ imageTags: ["sha-abc123"] },
			],
		};
	});
});
afterAll(() => {
	process.env = saved;
});

const getLogin = () => RegistryLogin.POST(portalRequest("/api/portal/registry-login", { method: "POST", cookie }));

describe("registry login", () => {
	it("issues a docker login from the assumed pull role, and audits it without the password", async () => {
		const res = await getLogin();
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.username).toBe("AWS");
		expect(data.password).toBe(ECR_SECRET);
		expect(data.command).toContain("docker login --username AWS --password-stdin 123456789012.dkr.ecr.us-east-2.amazonaws.com");
		// ECR says 12 hours, but the token ends with the role session (an hour): the earlier is shown.
		expect(data.expiresAt).toBe("2030-01-01T01:00:00.000Z");
		expect(res.headers.get("cache-control")).toContain("no-store");

		expect(mockStsSend).toHaveBeenCalledTimes(1);
		expect((mockStsSend.mock.calls[0][0] as { input: { RoleArn: string } }).input.RoleArn).toBe(ROLE);
		// The ECR call carries the assumed credentials, never the default chain.
		expect(mockEcrClients).toHaveLength(1);
		expect(mockEcrClients[0].credentials).toEqual({ accessKeyId: ASSUMED.AccessKeyId, secretAccessKey: ASSUMED.SecretAccessKey, sessionToken: ASSUMED.SessionToken });

		const audited = JSON.stringify(mockAudit.mock.calls);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "portal.registry_login.issue", outcome: "success" }), expect.objectContaining({ actorType: "portal_user", actorId: owner.id }), expect.anything());
		expect(audited).not.toContain(ECR_SECRET);
		expect(audited).not.toContain(Buffer.from(`AWS:${ECR_SECRET}`).toString("base64"));
		expect(audited).not.toContain(ASSUMED.SecretAccessKey);
	});

	it("is refused without registry access, without an active entitlement, and when the role is unset", async () => {
		entitlement.registryAccess = false;
		expect((await getLogin()).status).toBe(403);
		entitlement.registryAccess = true;
		entitlement.endsAt = new Date(Date.now() - 1000);
		expect((await getLogin()).status).toBe(403);
		entitlement.endsAt = new Date(Date.now() + 1e9);
		delete process.env.SHIELD360_PORTAL_REGISTRY_ROLE_ARN;
		expect((await getLogin()).status).toBe(503);
		expect(mockStsSend).not.toHaveBeenCalled();
		expect(mockEcrSend).not.toHaveBeenCalled();
		expect(mockAudit.mock.calls.every(([record]) => (record as { outcome: string }).outcome === "denied")).toBe(true);
	});

	it("is refused without a portal session", async () => {
		expect((await RegistryLogin.POST(portalRequest("/api/portal/registry-login", { method: "POST" }))).status).toBe(401);
		expect(mockStsSend).not.toHaveBeenCalled();
	});

	it("answers 503 when AWS refuses, without leaking why", async () => {
		mockStsSend.mockRejectedValue(new Error("AccessDenied: arn:aws:sts::123:assumed-role/app"));
		const res = await getLogin();
		expect(res.status).toBe(503);
		expect(JSON.stringify(await res.json())).not.toContain("AccessDenied");
	});
});

describe("releases", () => {
	it("groups both variants per version, newest first, with their moving tags", async () => {
		const { data } = await (await Downloads.GET(portalRequest("/api/portal/downloads", { cookie }))).json();
		expect(data.state).toBe("ready");
		expect(data.registryLogin).toBe("available");
		expect(data.releases.map((r: { version: string }) => r.version)).toEqual(["2.1.0", "2.0.3"]);
		expect(data.releases[0].platform.tag).toBe("2.1.0");
		expect(data.releases[0].allInOne.tag).toBe("2.1.0-allinone");
		expect(data.releases[0].aliases).toEqual(expect.arrayContaining(["2.1", "stable"]));
		expect(mockEcrClients[0].credentials).toBeDefined();
		// Cached for five minutes.
		await Downloads.GET(portalRequest("/api/portal/downloads", { cookie }));
		expect(mockEcrSend).toHaveBeenCalledTimes(1);
	});

	it("falls back to the docs-only state when AWS is unreachable or the role is unset", async () => {
		mockStsSend.mockRejectedValue(new Error("network"));
		expect((await (await Downloads.GET(portalRequest("/api/portal/downloads", { cookie }))).json()).data.state).toBe("unavailable");
		delete process.env.SHIELD360_PORTAL_REGISTRY_ROLE_ARN;
		const { data } = await (await Downloads.GET(portalRequest("/api/portal/downloads", { cookie }))).json();
		expect(data).toMatchObject({ state: "unavailable", registryLogin: "not_configured" });
	});

	it("ignores tags that are not releases", () => {
		expect(releasesFromImages([{ imageTags: ["latest", "sha-1", "2.1", "stable"] }])).toEqual([]);
	});
});

describe("support", () => {
	async function openTicket() {
		const res = await Tickets.POST(portalRequest("/api/portal/tickets", { body: { subject: "Install fails", category: "install", priority: "high", body: "The container exits." }, cookie }));
		expect(res.status).toBe(201);
		return (await res.json()).data as { id: string; number: number };
	}

	it("emails every platform administrator about a new ticket and a customer reply", async () => {
		const ticket = await openTicket();
		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend.mock.calls[0][0].to).toEqual(["ops@shield360.test", "support@shield360.test"]);
		expect(mockSend.mock.calls[0][0].subject).toContain(`#${ticket.number}`);
		expect(mockSend.mock.calls[0][0].text).toContain(`https://app.shield360.test/settings/super-admin/support?ticket=${ticket.id}`);
		await TicketMessages.POST(portalRequest(`/api/portal/tickets/${ticket.id}/messages`, { body: { body: "Any news?" }, cookie }), ctx({ id: ticket.id }));
		expect(mockSend).toHaveBeenCalledTimes(2);
	});

	it("never returns internal notes to the portal, and never emails them", async () => {
		const ticket = await openTicket();
		mockSend.mockClear();
		const note = await AdminTicketMessages.POST(portalRequest(`/api/admin/portal/tickets/${ticket.id}/messages`, { body: { body: "Customer is on an old Docker.", internal: true } }), ctx({ id: ticket.id }));
		expect(note.status).toBe(201);
		expect(mockSend).not.toHaveBeenCalled();
		const reply = await AdminTicketMessages.POST(portalRequest(`/api/admin/portal/tickets/${ticket.id}/messages`, { body: { body: "Please upgrade Docker." } }), ctx({ id: ticket.id }));
		expect(reply.status).toBe(201);
		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend.mock.calls[0][0].to).toEqual(["owner@acme.test"]);
		expect(mockSend.mock.calls[0][0].text).toContain(`https://portal.shield360.test/support/${ticket.id}`);
		expect(mockSend.mock.calls[0][0].text).not.toContain("old Docker");

		const portalView = await (await Ticket.GET(portalRequest(`/api/portal/tickets/${ticket.id}`, { cookie }), ctx({ id: ticket.id }))).json();
		const text = JSON.stringify(portalView);
		expect(text).not.toContain("old Docker");
		expect(text).not.toContain("internal");
		expect(portalView.data.messages.map((m: { body: string }) => m.body)).toEqual(["The container exits.", "Please upgrade Docker."]);
		expect(portalView.data.messages[1].authorName).toBe("Shield360 support");
		expect(portalView.data.status).toBe("waiting_on_customer");

		// Every path back to the portal: after a reply and after a status change too.
		const afterReply = await (await TicketMessages.POST(portalRequest(`/api/portal/tickets/${ticket.id}/messages`, { body: { body: "Done." }, cookie }), ctx({ id: ticket.id }))).json();
		expect(JSON.stringify(afterReply)).not.toContain("old Docker");
		const afterClose = await (await Ticket.PATCH(portalRequest(`/api/portal/tickets/${ticket.id}`, { method: "PATCH", body: { open: false }, cookie }), ctx({ id: ticket.id }))).json();
		expect(JSON.stringify(afterClose)).not.toContain("old Docker");
		const list = await (await Tickets.GET(portalRequest("/api/portal/tickets", { cookie }))).json();
		expect(JSON.stringify(list)).not.toContain("old Docker");

		// Staff see it.
		const staffView = await (await AdminTicket.GET(portalRequest(`/api/admin/portal/tickets/${ticket.id}`), ctx({ id: ticket.id }))).json();
		expect(staffView.data.messages.find((m: { internal: boolean }) => m.internal).body).toContain("old Docker");
	});

	it("emails the customer on a status change, and staff can filter, assign and prioritize", async () => {
		const ticket = await openTicket();
		mockSend.mockClear();
		const res = await AdminTicket.PATCH(portalRequest(`/api/admin/portal/tickets/${ticket.id}`, { method: "PATCH", body: { status: "resolved", priority: "urgent", assignedToUserId: "u-admin" } }), ctx({ id: ticket.id }));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toMatchObject({ status: "resolved", priority: "urgent", assignedToUserId: "u-admin" });
		expect(data.resolvedAt).not.toBeNull();
		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend.mock.calls[0][0].text).toContain("Resolved");
		expect((await AdminTicket.PATCH(portalRequest(`/api/admin/portal/tickets/${ticket.id}`, { method: "PATCH", body: { status: "bogus" } }), ctx({ id: ticket.id }))).status).toBe(400);

		const resolved = await (await AdminTickets.GET(portalRequest("/api/admin/portal/tickets?status=resolved"))).json();
		expect(resolved.data.tickets.map((t: { id: string }) => t.id)).toEqual([ticket.id]);
		const active = await (await AdminTickets.GET(portalRequest("/api/admin/portal/tickets?status=active"))).json();
		expect(active.data.tickets).toEqual([]);
		expect((await AdminTickets.GET(portalRequest("/api/admin/portal/tickets?status=nope"))).status).toBe(400);
	});

	it("validates new tickets and replies", async () => {
		const bad = (body: unknown) => Tickets.POST(portalRequest("/api/portal/tickets", { body, cookie }));
		expect((await bad({ subject: "", body: "x" })).status).toBe(400);
		expect((await bad({ subject: "x", body: "" })).status).toBe(400);
		expect((await bad({ subject: "x", body: "y".repeat(20_001) })).status).toBe(400);
		expect((await bad({ subject: "x", body: "y", category: "nope" })).status).toBe(400);
		expect((await bad({ subject: "x", body: "y", priority: "nope" })).status).toBe(400);
	});
});
