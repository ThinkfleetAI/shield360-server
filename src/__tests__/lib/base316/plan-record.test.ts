/**
 * @jest-environment node
 */
const usesBase316 = jest.fn(() => true);
jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", secretKey: "sk-test" }),
	usesBase316: () => usesBase316(),
}));

const organisationPlan = {
	findUnique: jest.fn(),
	upsert: jest.fn(),
	updateMany: jest.fn(),
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { get organisationPlan() { return organisationPlan; } } }));

import {
	applySubscription,
	currentSubscription,
	effectivePlanOf,
	getPlanRecord,
	planStatusFor,
	resetPlanRecordState,
	resolvePlanRecord,
	snapshotOf,
	touchOrganisationActivity,
} from "@/lib/base316/plan-record";
import type { Base316Subscription } from "@/lib/base316/api";

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;
const reply = (body: unknown, status = 200) =>
	Promise.resolve({ ok: status < 400, status, json: async () => body } as Response);

const subscription = (over: Partial<Base316Subscription> = {}): Base316Subscription => ({
	id: "sub_1",
	customerId: "cus_1",
	planVersionId: "pv_1",
	status: "ACTIVE",
	quantity: 8,
	currentPeriodStart: "2026-10-01T00:00:00.000Z",
	currentPeriodEnd: "2026-11-01T00:00:00.000Z",
	cancelAtPeriodEnd: false,
	trialEndsAt: null,
	canceledAt: null,
	createdAt: "2026-10-01T00:00:00.000Z",
	planVersion: { plan: { key: "team", name: "Team" } },
	...over,
});

const record = (over: Record<string, unknown> = {}) => ({
	organisationId: "org-1",
	plan: "team",
	status: "active",
	seats: 8,
	currentPeriodEnd: null,
	trialEndsAt: null,
	cancelAtPeriodEnd: false,
	base316SubscriptionId: "sub_1",
	base316PlanVersionId: null,
	base316PlanKey: "team",
	base316CustomerId: "cus_1",
	base316OrganizationId: null,
	limitOverrides: null,
	lastEventAt: null,
	lastActivityAt: null,
	idleWarnedAt: null,
	createdAt: new Date(),
	updatedAt: new Date(),
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	resetPlanRecordState();
	usesBase316.mockReturnValue(true);
	organisationPlan.upsert.mockImplementation(async ({ create }) => record(create));
});

describe("status and effective plan", () => {
	it("maps Base316 statuses", () => {
		expect(planStatusFor("PAST_DUE")).toBe("past_due");
		expect(planStatusFor("TRIALING")).toBe("trialing");
		expect(planStatusFor("weird")).toBe("active");
	});

	it("keeps what was paid for while past due, and falls back to Personal when paused or canceled", () => {
		expect(effectivePlanOf({ plan: "team", status: "past_due" })).toBe("team");
		expect(effectivePlanOf({ plan: "team", status: "paused" })).toBe("personal");
		expect(effectivePlanOf({ plan: "enterprise", status: "canceled" })).toBe("personal");
	});

	// SHIELD: plans — the self-serve tiers sell computers.
	it("allows as many computers as a self-serve tier's quantity, and Personal's one once it lapses", () => {
		const live = snapshotOf(record({ base316PlanKey: "attribution_monthly", seats: 6 }) as never);
		expect(live.limits.devices).toBe(6);
		expect(live.modules).toEqual(expect.arrayContaining(["developer", "finance", "security"]));
		expect(live.modules).not.toContain("compliance");
		const lapsed = snapshotOf(record({ base316PlanKey: "attribution_monthly", seats: 6, status: "canceled" }) as never);
		expect(lapsed.limits.devices).toBe(1);
	});

	it("applies Personal limits to a canceled Team record without deleting anything", () => {
		const snap = snapshotOf(record({ status: "canceled" }) as never);
		expect(snap.plan).toBe("team");
		expect(snap.effectivePlan).toBe("personal");
		expect(snap.limits.seats).toBe(1);
	});
});

describe("choosing the current subscription", () => {
	it("prefers the newest one that has not ended", () => {
		const chosen = currentSubscription([
			subscription({ id: "old", createdAt: "2026-01-01T00:00:00Z" }),
			subscription({ id: "gone", status: "CANCELED", createdAt: "2026-12-01T00:00:00Z" }),
			subscription({ id: "new", createdAt: "2026-06-01T00:00:00Z" }),
		]);
		expect(chosen?.id).toBe("new");
	});
});

describe("applying a subscription", () => {
	it("writes plan, status, seats and period end", async () => {
		organisationPlan.findUnique.mockResolvedValue(null);
		const { applied } = await applySubscription("org-1", subscription(), new Date("2026-10-02T00:00:00Z"));
		expect(applied).toBe(true);
		const { create } = organisationPlan.upsert.mock.calls[0][0];
		expect(create).toMatchObject({ plan: "team", status: "active", seats: 8, base316SubscriptionId: "sub_1" });
		expect(create.currentPeriodEnd).toEqual(new Date("2026-11-01T00:00:00.000Z"));
	});

	it("records who bills it: a cloud marketplace by name, Base316 itself as null (cloud marketplaces)", async () => {
		organisationPlan.findUnique.mockResolvedValue(null);
		await applySubscription("org-1", subscription({ billedThrough: "AZURE" }), new Date("2026-10-02T00:00:00Z"));
		expect(organisationPlan.upsert.mock.calls[0][0].create.billedThrough).toBe("AZURE");
		await applySubscription("org-1", subscription({ billedThrough: "BASE316" }), new Date("2026-10-03T00:00:00Z"));
		expect(organisationPlan.upsert.mock.calls[1][0].create.billedThrough).toBeNull();
		await applySubscription("org-1", subscription({ billedThrough: "<script>" }), new Date("2026-10-04T00:00:00Z"));
		expect(organisationPlan.upsert.mock.calls[2][0].create.billedThrough).toBeNull();
	});

	it("skips an event older than the last one applied", async () => {
		organisationPlan.findUnique.mockResolvedValue(record({ lastEventAt: new Date("2026-10-05T00:00:00Z") }));
		const { applied } = await applySubscription("org-1", subscription(), new Date("2026-10-02T00:00:00Z"));
		expect(applied).toBe(false);
		expect(organisationPlan.upsert).not.toHaveBeenCalled();
	});

	it("records an ended subscription as canceled, keeping the plan it was", async () => {
		organisationPlan.findUnique.mockResolvedValue(record());
		await applySubscription("org-1", null);
		const { update } = organisationPlan.upsert.mock.calls[0][0];
		expect(update).toMatchObject({ plan: "team", status: "canceled" });
	});
});

describe("reading the record", () => {
	it("caches a read for a short while", async () => {
		organisationPlan.findUnique.mockResolvedValue(record());
		await getPlanRecord("org-1");
		await getPlanRecord("org-1");
		expect(organisationPlan.findUnique).toHaveBeenCalledTimes(1);
	});

	it("fills a missing record from Base316", async () => {
		organisationPlan.findUnique.mockResolvedValue(null);
		fetchMock
			.mockReturnValueOnce(reply({ data: [{ id: "cus_1", externalId: "org-1" }] }))
			.mockReturnValueOnce(reply({ data: [subscription()] }));
		const filled = await resolvePlanRecord("org-1");
		expect(filled?.plan).toBe("team");
		expect(String(fetchMock.mock.calls[0][0])).toContain("/v1/customers?externalId=org-1");
	});

	it("makes a customer with no subscription Personal", async () => {
		organisationPlan.findUnique.mockResolvedValue(null);
		fetchMock
			.mockReturnValueOnce(reply({ data: [{ id: "cus_1", externalId: "org-1" }] }))
			.mockReturnValueOnce(reply({ data: [] }));
		expect((await resolvePlanRecord("org-1"))?.plan).toBe("personal");
	});

	it("answers null when Base316 cannot be reached, so the caller decides", async () => {
		const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
		organisationPlan.findUnique.mockResolvedValue(null);
		fetchMock.mockRejectedValue(new Error("down"));
		expect(await resolvePlanRecord("org-1")).toBeNull();
		log.mockRestore();
	});

	it("never calls Base316 outside the cloud edition", async () => {
		usesBase316.mockReturnValue(false);
		organisationPlan.findUnique.mockResolvedValue(null);
		expect(await resolvePlanRecord("org-1")).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("activity", () => {
	it("is written at most once an hour per organization", async () => {
		organisationPlan.updateMany.mockResolvedValue({ count: 1 });
		await touchOrganisationActivity("org-1");
		await touchOrganisationActivity("org-1");
		expect(organisationPlan.updateMany).toHaveBeenCalledTimes(1);
		expect(organisationPlan.updateMany.mock.calls[0][0].data.idleWarnedAt).toBeNull();
	});

	it("is a no-op outside the cloud edition", async () => {
		usesBase316.mockReturnValue(false);
		await touchOrganisationActivity("org-1");
		expect(organisationPlan.updateMany).not.toHaveBeenCalled();
	});
});
