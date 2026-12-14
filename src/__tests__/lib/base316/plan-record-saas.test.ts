/**
 * @jest-environment node
 *
 * SHIELD: plans (SaaS base + add-ons) — the effective allowances are read
 * from Base316's effective entitlements for the customer (which include the
 * addons on the subscription; nothing is summed here) and stored on the plan
 * record; the snapshot's limits use them, else the tier's defaults. A plan
 * version change clears them; Base316 not answering keeps what was stored.
 */
jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", secretKey: "sk-test" }),
	usesBase316: () => true,
}));

const organisationPlan = { findUnique: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() };
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { get organisationPlan() { return organisationPlan; } } }));

import { Prisma } from "@prisma/client";
import {
	applySubscription,
	liveAddOns,
	readEffectiveLimits,
	refreshEffectiveLimits,
	resetPlanRecordState,
	snapshotOf,
} from "@/lib/base316/plan-record";
import type { Base316Subscription } from "@/lib/base316/api";

const subscription = (over: Partial<Base316Subscription> = {}): Base316Subscription => ({
	id: "sub_base",
	customerId: "cus_1",
	planVersionId: "pv_team_2",
	status: "ACTIVE",
	quantity: 1,
	currentPeriodStart: "2026-10-01T00:00:00.000Z",
	currentPeriodEnd: "2026-11-01T00:00:00.000Z",
	cancelAtPeriodEnd: false,
	trialEndsAt: null,
	canceledAt: null,
	createdAt: "2026-10-01T00:00:00.000Z",
	planVersion: { planId: "plan_team", plan: { key: "saas_team_monthly" } },
	...over,
});

const record = (over: Record<string, unknown> = {}) =>
	({
		organisationId: "org-1",
		plan: "team",
		status: "active",
		seats: 1,
		currentPeriodEnd: null,
		trialEndsAt: null,
		cancelAtPeriodEnd: false,
		base316SubscriptionId: "sub_base",
		base316PlanVersionId: "pv_team_2",
		base316PlanKey: "saas_team_monthly",
		base316SubscriptionCreatedAt: null,
		base316CustomerId: "cus_1",
		base316OrganizationId: null,
		limitOverrides: null,
		addOns: [],
		effectiveLimits: null,
		lastEventAt: null,
		lastActivityAt: null,
		idleWarnedAt: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		...over,
	}) as never;

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;
const reply = (body: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body } as Response);
// A GET /v1/customers/:id/entitlements row: the plan's limit plus the addons', as Base316 adds them.
const evaluated = (featureKey: string, limit: number | null, planVersionId = "pv_team_2") => ({
	featureKey,
	featureType: "QUANTITY",
	allowed: true,
	reason: null,
	limit,
	source: { plan: { planKey: "saas_team_monthly", planVersionId }, addons: null },
});

beforeEach(() => {
	jest.clearAllMocks();
	resetPlanRecordState();
	jest.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("snapshot limits", () => {
	it("uses the stored allowances on a live SaaS tier", () => {
		const snapshot = snapshotOf(record({ effectiveLimits: { productionApps: 8, computers: 9 } }));
		expect(snapshot.saasTier).toBe("team");
		expect(snapshot.allowancesFromBase316).toBe(true);
		expect(snapshot.limits).toMatchObject({ productionApps: 8, devices: 9, telemetrySpansPerMonth: 1_000_000 });
	});

	it("falls back to the tier's defaults, and to Free once the subscription lapses", () => {
		const defaults = snapshotOf(record());
		expect(defaults.allowancesFromBase316).toBe(false);
		expect(defaults.limits).toMatchObject({ productionApps: 3, devices: 5 });
		const lapsed = snapshotOf(record({ status: "canceled", effectiveLimits: { productionApps: 8 } }));
		expect(lapsed.saasTier).toBeNull();
		expect(lapsed.limits).toMatchObject({ productionApps: 1, devices: 1 });
	});
});

describe("refreshEffectiveLimits", () => {
	it("stores Base316's effective entitlements, which already include the addons", async () => {
		fetchMock.mockImplementation((url: string) => {
			const path = new URL(url).pathname;
			if (path === "/v1/customers/cus_1/entitlements") {
				return reply({
					customerId: "cus_1",
					data: [evaluated("production_apps", 7), evaluated("computers", 5), evaluated("module_finance", null)],
				});
			}
			return reply({}, 404);
		});
		await expect(refreshEffectiveLimits("org-1", "cus_1", [subscription()])).resolves.toBe(true);
		const { data, where } = organisationPlan.updateMany.mock.calls[0][0];
		expect(where).toEqual({ organisationId: "org-1" });
		expect(data.effectiveLimits).toMatchObject({ productionApps: 7, computers: 5, telemetrySpansPerMonth: 1_000_000, logGbPerMonth: 10, retentionDays: 30 });
		// One read: no plan versions, no add-on subscriptions.
		expect(fetchMock).toHaveBeenCalledTimes(1);
		// The secret key is sent, never in a URL.
		expect(fetchMock.mock.calls.every(([url]) => !String(url).includes("sk-test"))).toBe(true);
	});

	it("asks nothing for a plan that is not a SaaS tier", async () => {
		await refreshEffectiveLimits("org-1", "cus_1", [subscription({ planVersion: { planId: "p", plan: { key: "enterprise" } } })]);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(organisationPlan.updateMany).not.toHaveBeenCalled();
	});

	it("never takes an old extra_ add-on plan subscription for the base plan", async () => {
		const older = subscription();
		const addOnPlan = subscription({ id: "sub_extra", createdAt: "2026-10-05T00:00:00.000Z", planVersion: { planId: "plan_x", plan: { key: "extra_apps_monthly" } } });
		fetchMock.mockImplementation(() => reply({ data: [evaluated("production_apps", 4)] }));
		await expect(refreshEffectiveLimits("org-1", "cus_1", [older, addOnPlan])).resolves.toBe(true);
		expect(organisationPlan.updateMany.mock.calls[0][0].data.effectiveLimits).toMatchObject({ productionApps: 4 });
	});

	it("stores nothing when Base316 evaluated another plan version", async () => {
		fetchMock.mockImplementation(() => reply({ data: [evaluated("production_apps", 99, "pv_other")] }));
		await expect(refreshEffectiveLimits("org-1", "cus_1", [subscription()])).resolves.toBe(false);
		expect(organisationPlan.updateMany).not.toHaveBeenCalled();
		await expect(readEffectiveLimits("org-1", "cus_1", [subscription()])).rejects.toThrow(/pv_other/);
	});

	it("keeps what was stored when Base316 cannot be read (and readEffectiveLimits throws, for a retry)", async () => {
		fetchMock.mockImplementation(() => reply({}, 503));
		await expect(refreshEffectiveLimits("org-1", "cus_1", [subscription()])).resolves.toBe(false);
		expect(organisationPlan.updateMany).not.toHaveBeenCalled();
		await expect(readEffectiveLimits("org-1", "cus_1", [subscription()])).rejects.toThrow(/503/);
	});
});

describe("liveAddOns", () => {
	it("tracks module SKU add-ons only, never the SaaS quantity add-ons", () => {
		const addOns = liveAddOns([
			subscription({ id: "sub_sec", planVersion: { planId: "p1", plan: { key: "addon_security_monthly" } } }),
			subscription({ id: "sub_extra", planVersion: { planId: "p2", plan: { key: "extra_apps_monthly" } } }),
		]);
		expect(addOns.map((a) => a.key)).toEqual(["addon_security_monthly"]);
	});

	it("still reads an old stored extra_ add-on without granting anything", () => {
		const snapshot = snapshotOf(record({ addOns: [{ key: "extra_apps_monthly", subscriptionId: "sub_x", quantity: 3 }] }));
		expect(snapshot.modules).not.toContain("security");
		expect(snapshot.limits.productionApps).toBe(3);
	});
});

describe("applySubscription", () => {
	it("clears stored allowances when the plan version changes", async () => {
		organisationPlan.findUnique.mockResolvedValue(record({ base316PlanVersionId: "pv_team_1", effectiveLimits: { productionApps: 9 } }));
		organisationPlan.upsert.mockResolvedValue(record());
		await applySubscription("org-1", subscription());
		expect(organisationPlan.upsert.mock.calls[0][0].update.effectiveLimits).toBe(Prisma.DbNull);
	});

	it("keeps them for an event about the same version", async () => {
		organisationPlan.findUnique.mockResolvedValue(record({ effectiveLimits: { productionApps: 9 } }));
		organisationPlan.upsert.mockResolvedValue(record());
		await applySubscription("org-1", subscription());
		expect(organisationPlan.upsert.mock.calls[0][0].update).not.toHaveProperty("effectiveLimits");
	});
});
