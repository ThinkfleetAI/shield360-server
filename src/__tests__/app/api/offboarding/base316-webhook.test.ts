/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

const mockClose = jest.fn();
const mockReopen = jest.fn();
jest.mock("@/lib/offboarding/lifecycle", () => ({
	closeOrganisation: (...a: unknown[]) => mockClose(...a),
	reopenOrganisation: (...a: unknown[]) => mockReopen(...a),
}));
const mockAudit = jest.fn();
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: (...a: unknown[]) => mockAudit(...a) }));
const mockOrg = jest.fn();
const mockPlanFind = jest.fn();
const mockPlanUpsert = jest.fn();
const mockSeen = jest.fn();
const mockMark = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return {
			organisation: { findUnique: (...a: unknown[]) => mockOrg(...a) },
			organisationPlan: {
				findUnique: (...a: unknown[]) => mockPlanFind(...a),
				upsert: (...a: unknown[]) => mockPlanUpsert(...a),
			},
			billingWebhookEvent: {
				findUnique: (...a: unknown[]) => mockSeen(...a),
				create: (...a: unknown[]) => mockMark(...a),
			},
		};
	},
}));

import { createHmac } from "crypto";
import { POST } from "@/app/api/billing/base316/webhook/route";
import { verifySignature } from "@/lib/base316/webhooks";

// A made-up signing secret for the test deliveries.
const SIGNING = ["test", "signing", "value"].join("-");

function sign(body: string, at = Math.floor(Date.now() / 1000), secret = SIGNING) {
	const v1 = createHmac("sha256", secret).update(`${at}.${body}`).digest("hex");
	return `t=${at},v1=${v1}`;
}

function delivery(body: string, signature: string | null = sign(body)) {
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (signature) headers["base316-signature"] = signature;
	return new Request("http://x/api/billing/base316/webhook", { method: "POST", headers, body });
}

const env = { ...process.env };
let subscriptionState: Record<string, unknown> = {};
const realFetch = global.fetch;
beforeEach(() => {
	jest.clearAllMocks();
	process.env = {
		...env,
		SHIELD360_EDITION: "cloud",
		BASE316_API_URL: "https://api.base316.test",
		BASE316_PUBLISHABLE_KEY: "pk",
		BASE316_SECRET_KEY: "sk",
		BASE316_WEBHOOK_SECRET: SIGNING,
	};
	mockOrg.mockResolvedValue({ id: "org1" });
	mockClose.mockResolvedValue({ changed: true });
	mockReopen.mockResolvedValue(true);
	mockSeen.mockResolvedValue(null);
	mockMark.mockResolvedValue({});
	mockPlanFind.mockResolvedValue(null);
	mockPlanUpsert.mockImplementation(async ({ create }) => ({ organisationId: "org1", ...create }));
	subscriptionState = { status: "CANCELED", quantity: 1, planVersion: { plan: { key: "team" } } };
	global.fetch = jest.fn(async (url: string) => {
		if (String(url).includes("/v1/customers/")) return { ok: true, status: 200, json: async () => ({ id: "cus_1", externalId: "org1" }) };
		if (String(url).includes("/v1/subscriptions/")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({ id: "sub_1", customerId: "cus_1", planVersionId: "pv", createdAt: "2026-10-01T00:00:00Z", currentPeriodEnd: "2026-11-01T00:00:00Z", cancelAtPeriodEnd: false, trialEndsAt: null, ...subscriptionState }),
			};
		}
		return { ok: false, status: 404, json: async () => ({}) };
	}) as never;
});
afterAll(() => {
	process.env = env;
	global.fetch = realFetch;
});

const canceled = JSON.stringify({ id: "evt_1", type: "subscription.canceled", data: { subscriptionId: "sub_1", customerId: "cus_1", reason: "period_end" } });

describe("verifySignature", () => {
	it("accepts a genuine delivery and refuses altered, stale, or unsigned ones", () => {
		const now = 1_800_000_000;
		const body = '{"a":1}';
		expect(verifySignature(body, sign(body, now), SIGNING, now)).toBe(true);
		expect(verifySignature('{"a":2}', sign(body, now), SIGNING, now)).toBe(false);
		expect(verifySignature(body, sign(body, now - 301), SIGNING, now)).toBe(false);
		expect(verifySignature(body, sign(body, now, "other"), SIGNING, now)).toBe(false);
		expect(verifySignature(body, null, SIGNING, now)).toBe(false);
		expect(verifySignature(body, "t=abc,v1=00", SIGNING, now)).toBe(false);
	});
});

describe("POST /api/billing/base316/webhook", () => {
	it("does not exist outside the cloud edition", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		expect((await POST(delivery(canceled))).status).toBe(404);
	});

	it("does not exist without a signing secret", async () => {
		delete process.env.BASE316_WEBHOOK_SECRET;
		expect((await POST(delivery(canceled))).status).toBe(404);
	});

	it("refuses an unsigned or wrongly signed delivery without acting on it", async () => {
		expect((await POST(delivery(canceled, null))).status).toBe(400);
		expect((await POST(delivery(canceled, sign(canceled, undefined, "attacker")))).status).toBe(400);
		expect(mockClose).not.toHaveBeenCalled();
		expect(global.fetch).not.toHaveBeenCalled();
	});

	it("answers 400 to a signed delivery that is not JSON", async () => {
		expect((await POST(delivery("{not json"))).status).toBe(400);
	});

	it("closes the organization when its subscription has ended", async () => {
		const response = await POST(delivery(canceled));
		expect(response.status).toBe(200);
		expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe("https://api.base316.test/v1/customers/cus_1");
		expect(mockPlanUpsert.mock.calls[0][0].create).toMatchObject({ status: "canceled", plan: "team" });
		expect(mockMark).toHaveBeenCalledWith({ data: expect.objectContaining({ id: "evt_1", outcome: "closed" }) });
		expect(mockClose).toHaveBeenCalledWith({ organisationId: "org1", reason: "subscription_ended" });
		expect(mockAudit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "organisation.close", metadata: expect.objectContaining({ source: "base316" }) }),
			{ actorType: "system", organisationId: "org1" }
		);
	});

	it("does not close for a cancellation only scheduled for the end of the paid period", async () => {
		subscriptionState = { status: "ACTIVE", cancelAtPeriodEnd: true, quantity: 3, planVersion: { plan: { key: "team" } } };
		const scheduled = JSON.stringify({ type: "subscription.updated", data: { subscriptionId: "sub_1", customerId: "cus_1", change: "cancel_scheduled" } });
		await POST(delivery(scheduled));
		expect(mockClose).not.toHaveBeenCalled();
		expect(mockPlanUpsert.mock.calls[0][0].create).toMatchObject({ status: "active", cancelAtPeriodEnd: true });
	});

	it("a new subscription reopens only an organization a lapse closed", async () => {
		subscriptionState = { status: "ACTIVE", quantity: 5, planVersion: { plan: { key: "team" } } };
		const created = JSON.stringify({ type: "subscription.created", data: { subscriptionId: "sub_1", customerId: "cus_1" } });
		const body = await (await POST(delivery(created))).json();
		expect(mockReopen).toHaveBeenCalledWith("org1", "subscription_ended");
		expect(body.action).toBe("reopened");
		expect(mockPlanUpsert.mock.calls[0][0].create).toMatchObject({ plan: "team", seats: 5, status: "active" });
	});

	it("records an upgrade and audits the plan change", async () => {
		mockReopen.mockResolvedValue(false);
		mockPlanFind.mockResolvedValue({ organisationId: "org1", plan: "personal", status: "active", seats: null, lastEventAt: null });
		mockPlanUpsert.mockImplementation(async ({ update }) => ({ organisationId: "org1", ...update }));
		subscriptionState = { status: "ACTIVE", quantity: 4, planVersion: { plan: { key: "team" } } };
		const changed = JSON.stringify({ id: "evt_2", type: "subscription.updated", data: { subscriptionId: "sub_1", customerId: "cus_1", change: "plan_changed" } });
		const body = await (await POST(delivery(changed))).json();
		expect(body.action).toBe("upgraded");
		expect(mockAudit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "organisation.plan.change", metadata: expect.objectContaining({ fromPlan: "personal", toPlan: "team" }) }),
			expect.anything()
		);
	});

	it("follows a move to past due without taking the plan away", async () => {
		mockPlanFind.mockResolvedValue({ organisationId: "org1", plan: "team", status: "active", seats: 4, lastEventAt: null });
		mockPlanUpsert.mockImplementation(async ({ update }) => ({ organisationId: "org1", ...update }));
		subscriptionState = { status: "PAST_DUE", quantity: 4, planVersion: { plan: { key: "team" } } };
		const pastDue = JSON.stringify({ type: "subscription.updated", data: { subscriptionId: "sub_1", customerId: "cus_1", change: "past_due" } });
		await POST(delivery(pastDue));
		expect(mockPlanUpsert.mock.calls[0][0].update).toMatchObject({ plan: "team", status: "past_due" });
		expect(mockClose).not.toHaveBeenCalled();
		expect(mockReopen).not.toHaveBeenCalled();
	});

	it("records a failed payment without changing the plan", async () => {
		const failed = JSON.stringify({ type: "payment.failed", data: { invoiceId: "inv_1", customerId: "cus_1", failureCode: "card_declined" } });
		const body = await (await POST(delivery(failed))).json();
		expect(body.action).toBe("recorded");
		expect(mockPlanUpsert).not.toHaveBeenCalled();
	});

	it("acknowledges a delivery it has already handled without applying it again", async () => {
		mockSeen.mockResolvedValue({ id: "evt_1" });
		const body = await (await POST(delivery(canceled))).json();
		expect(body.action).toBe("duplicate");
		expect(mockClose).not.toHaveBeenCalled();
		expect(global.fetch).not.toHaveBeenCalled();
	});

	it("ignores events it does not act on", async () => {
		const other = JSON.stringify({ id: "evt_9", type: "invoice.paid", data: {} });
		expect((await (await POST(delivery(other))).json()).action).toBe("ignored");
	});

	it("does nothing for a customer with no organization here", async () => {
		mockOrg.mockResolvedValue(null);
		const body = await (await POST(delivery(canceled))).json();
		expect(body.action).toBe("no-organisation");
		expect(mockClose).not.toHaveBeenCalled();
	});

	it("asks Base316 to retry when the customer cannot be looked up", async () => {
		global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 502 }) as never;
		expect((await POST(delivery(canceled))).status).toBe(503);
		expect(mockClose).not.toHaveBeenCalled();
	});
});
