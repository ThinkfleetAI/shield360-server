/**
 * @jest-environment node
 *
 * SHIELD: operator console routes — a 404 everywhere unless the console is
 * on; otherwise only the provider's own staff, signed in with a second
 * factor, and only admins add or change customers; malformed input is a 400;
 * the ingest takes no session but refuses what is not a signed batch; every
 * staff action is audited.
 */
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("next-auth/jwt", () => ({ getToken: jest.fn() }));
jest.mock("@/lib/ops/audit", () => ({ opsAudit: jest.fn(async () => undefined) }));
jest.mock("@/lib/ops/queue", () => ({ listQueue: jest.fn(async () => ({ items: [], facets: { severity: {}, kind: {}, customer: {} } })), assignItem: jest.fn(async (id: string) => id === "item_1") }));
jest.mock("@/lib/ops/customers", () => ({
	...jest.requireActual("@/lib/ops/customers"),
	listCustomers: jest.fn(async () => []),
	createCustomer: jest.fn(async () => ({ id: "cust_new", connection: "S360C1.x", enrolExpiresAt: "2026-12-08T00:00:00.000Z" })),
	customerOverview: jest.fn(async (id: string) => (id === "cust_a" ? { id } : null)),
	setCustomerStatus: jest.fn(async () => undefined),
	reissueConnection: jest.fn(async () => ({ id: "cust_a", connection: "S360C1.y", enrolExpiresAt: "x" })),
}));
jest.mock("@/lib/ops/outbound", () => ({ ...jest.requireActual("@/lib/ops/outbound"), createOutbound: jest.fn(async () => ({ id: "msg_1", type: "finding", body: { severity: "high" } })) }));
jest.mock("@/lib/ops/ingest", () => ({ receiveBatch: jest.fn(async () => ({ ok: false, reason: "bad_signature", customerId: "cust_a" })) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true }) }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Queue from "@/app/api/ops/queue/route";
import * as Customers from "@/app/api/ops/customers/route";
import * as Customer from "@/app/api/ops/customers/[id]/route";
import * as Outbound from "@/app/api/ops/customers/[id]/outbound/route";
import * as Item from "@/app/api/ops/items/[id]/route";
import * as Ingest from "@/app/api/ops/ingest/route";
import { getCurrentUser } from "@/lib/session";
import { getToken } from "next-auth/jwt";
import { opsAudit } from "@/lib/ops/audit";
import { createCustomer } from "@/lib/ops/customers";
import { createOutbound } from "@/lib/ops/outbound";
import { receiveBatch } from "@/lib/ops/ingest";

class FullResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const req = (url: string, method = "GET", body?: string) => new Request(`http://localhost${url}`, { method, body, headers: { "Content-Type": "application/json" } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const status = (r: unknown) => (r as FullResponse).status;
const as = (email: string, mfa = true) => {
	mocked(getCurrentUser).mockResolvedValue({ id: "u1", email, name: "Ana" });
	mocked(getToken).mockResolvedValue({ mfa });
};

beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_OPS_CONSOLE = "1";
	process.env.SHIELD360_OPS_ADMINS = "boss@shield360.ai";
	delete process.env.SHIELD360_OPS_STAFF;
	as("ana@shield360.ai");
});
afterAll(() => {
	delete process.env.SHIELD360_OPS_CONSOLE;
	delete process.env.SHIELD360_OPS_ADMINS;
});

describe("console switched off", () => {
	it("answers 404 on every route, the ingest included", async () => {
		delete process.env.SHIELD360_OPS_CONSOLE;
		expect(status(await Queue.GET(req("/api/ops/queue")))).toBe(404);
		expect(status(await Customers.GET(req("/api/ops/customers")))).toBe(404);
		expect(status(await Ingest.POST(req("/api/ops/ingest", "POST", JSON.stringify({ batch: "x" }))))).toBe(404);
		expect(mocked(receiveBatch)).not.toHaveBeenCalled();
	});
});

describe("who may use it", () => {
	it("refuses nobody signed in, somebody outside the provider, and a sign-in without a second factor", async () => {
		mocked(getCurrentUser).mockResolvedValue(null);
		expect(status(await Queue.GET(req("/api/ops/queue")))).toBe(401);
		as("eve@customer.com");
		expect(status(await Queue.GET(req("/api/ops/queue")))).toBe(403);
		as("ana@shield360.ai.evil.com");
		expect(status(await Queue.GET(req("/api/ops/queue")))).toBe(403);
		as("ana@shield360.ai", false);
		const refused = (await Queue.GET(req("/api/ops/queue"))) as unknown as FullResponse;
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ code: "mfa_required" });
	});

	it("lets provider staff with MFA read, and limits staff to the allow-list when one is set", async () => {
		expect(status(await Queue.GET(req("/api/ops/queue")))).toBe(200);
		process.env.SHIELD360_OPS_STAFF = "someone@shield360.ai";
		expect(status(await Queue.GET(req("/api/ops/queue")))).toBe(403);
	});

	it("keeps customer changes to admins", async () => {
		const body = JSON.stringify({ name: "Acme" });
		expect(status(await Customers.POST(req("/api/ops/customers", "POST", body)))).toBe(403);
		expect(status(await Customer.PATCH(req("/api/ops/customers/cust_a", "PATCH", JSON.stringify({ status: "disabled" })), ctx("cust_a")))).toBe(403);
		expect(mocked(createCustomer)).not.toHaveBeenCalled();
		as("boss@shield360.ai");
		expect(status(await Customers.POST(req("/api/ops/customers", "POST", body)))).toBe(201);
		expect(mocked(opsAudit)).toHaveBeenCalledWith(expect.objectContaining({ admin: true }), "ops.customer.create", { customerId: "cust_new" }, expect.anything(), "success", expect.anything());
		// The connection string is never in the audit log.
		expect(JSON.stringify(mocked(opsAudit).mock.calls)).not.toContain("S360C1");
	});
});

describe("input", () => {
	beforeEach(() => as("boss@shield360.ai"));

	it("answers malformed JSON and bad fields with 400", async () => {
		expect(status(await Customers.POST(req("/api/ops/customers", "POST", "{nope")))).toBe(400);
		expect(status(await Customers.POST(req("/api/ops/customers", "POST", JSON.stringify({ name: "" }))))).toBe(400);
		expect(status(await Customers.POST(req("/api/ops/customers", "POST", JSON.stringify({ name: "A", licenseId: "bad id!" }))))).toBe(400);
		expect(status(await Customer.PATCH(req("/api/ops/customers/cust_a", "PATCH", JSON.stringify({ status: "deleted" })), ctx("cust_a")))).toBe(400);
		expect(status(await Outbound.POST(req("/api/ops/customers/cust_a/outbound", "POST", JSON.stringify({ type: "exec", body: {} })), ctx("cust_a")))).toBe(400);
		expect(status(await Item.PATCH(req("/api/ops/items/item_1", "PATCH", JSON.stringify({ assign: "someone-else" })), ctx("item_1")))).toBe(400);
		expect(mocked(createOutbound)).not.toHaveBeenCalled();
	});

	it("refuses bad ids and unknown records", async () => {
		expect(status(await Customer.GET(req("/api/ops/customers/x"), ctx("../etc")))).toBe(404);
		expect(status(await Customer.GET(req("/api/ops/customers/cust_z"), ctx("cust_z")))).toBe(404);
		expect(status(await Item.PATCH(req("/api/ops/items/item_9", "PATCH", JSON.stringify({ assign: "me" })), ctx("item_9")))).toBe(404);
	});

	it("audits what staff send back and who takes an item", async () => {
		as("ana@shield360.ai");
		expect(status(await Outbound.POST(req("/api/ops/customers/cust_a/outbound", "POST", JSON.stringify({ type: "finding", body: {} })), ctx("cust_a")))).toBe(201);
		expect(status(await Item.PATCH(req("/api/ops/items/item_1", "PATCH", JSON.stringify({ assign: "me" })), ctx("item_1")))).toBe(200);
		expect(mocked(opsAudit).mock.calls.map((c) => c[1])).toEqual(["ops.outbound.finding", "ops.item.assign"]);
	});
});

describe("ingest", () => {
	it("takes no session, refuses what is not a batch, and audits a bad signature", async () => {
		mocked(getCurrentUser).mockResolvedValue(null);
		expect(status(await Ingest.POST(req("/api/ops/ingest", "POST", "{nope")))).toBe(400);
		expect(status(await Ingest.POST(req("/api/ops/ingest", "POST", JSON.stringify({ batch: 1 }))))).toBe(400);
		const refused = (await Ingest.POST(req("/api/ops/ingest", "POST", JSON.stringify({ batch: "S360R1.a.b" })))) as unknown as FullResponse;
		expect(refused.status).toBe(401);
		expect(await refused.json()).toEqual({ code: "bad_signature" });
		expect(mocked(opsAudit)).toHaveBeenCalledWith(null, "ops.ingest.refuse", { customerId: "cust_a" }, { reason: "bad_signature" }, "denied", expect.anything());
	});

	it("hands back the customer's messages on success", async () => {
		mocked(receiveBatch).mockResolvedValueOnce({ ok: true, customerId: "cust_a", duplicate: false, pinned: true, inbound: ["t1"] });
		const accepted = (await Ingest.POST(req("/api/ops/ingest", "POST", JSON.stringify({ batch: "S360R1.a.b" })))) as unknown as FullResponse;
		expect(accepted.status).toBe(200);
		expect(await accepted.json()).toEqual({ data: { accepted: true, duplicate: false, keyPinned: true, inbound: ["t1"] } });
		expect(mocked(opsAudit)).toHaveBeenCalledWith(null, "ops.customer.key_pinned", { customerId: "cust_a" }, {}, "success", expect.anything());
	});
});
