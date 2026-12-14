/**
 * @jest-environment node
 *
 * SHIELD: plans (SaaS base + add-ons) — extras are Base316 addons on the one
 * subscription. A subscription.updated with an addon_* change, or an
 * entitlement.updated, re-reads the customer's effective entitlements (which
 * include the addons) and stores the allowances. The subscription itself
 * still follows lastEventAt; the allowances are re-read even for a late
 * delivery, because what is read is Base316's state now. A failed read
 * throws, so Base316 redelivers.
 */
jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", secretKey: "sk-test" }),
	usesBase316: () => true,
}));

const mockDb = {
	plan: null as null | Record<string, unknown>,
	upserts: [] as Record<string, unknown>[],
	limits: [] as Record<string, unknown>[],
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisation: { findUnique: jest.fn(async () => ({ id: "org-1" })) },
		organisationPlan: {
			findUnique: jest.fn(async () => mockDb.plan),
			upsert: jest.fn(async (args: { update: Record<string, unknown> }) => {
				mockDb.upserts.push(args.update);
				mockDb.plan = { ...(mockDb.plan || {}), ...args.update };
				return mockDb.plan;
			}),
			updateMany: jest.fn(async (args: { data: Record<string, unknown> }) => {
				mockDb.limits.push(args.data);
				mockDb.plan = { ...(mockDb.plan || {}), ...args.data };
				return { count: 1 };
			}),
		},
	},
}));
const mockSubscriptions: Record<string, unknown>[] = [];
const mockEntitlements = jest.fn();
jest.mock("@/lib/base316/api", () => ({
	...jest.requireActual("@/lib/base316/api"),
	getSubscription: jest.fn(async (id: string) => mockSubscriptions.find((s) => s.id === id) ?? null),
	listSubscriptions: jest.fn(async () => mockSubscriptions),
	customerEntitlements: (...args: unknown[]) => mockEntitlements(...args),
}));
jest.mock("@/lib/base316/webhooks", () => ({ organisationForEvent: jest.fn(async () => "org-1") }));
const mockClose = jest.fn(async () => ({ changed: true }));
jest.mock("@/lib/offboarding/lifecycle", () => ({
	closeOrganisation: (...a: unknown[]) => mockClose(...(a as [])),
	reopenOrganisation: jest.fn(async () => false),
}));
const mockAudit = jest.fn(async () => undefined);
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: (...a: unknown[]) => mockAudit(...(a as [])) }));

import { addonChange, EVENT_ACTIONS, processEvent } from "@/lib/base316/webhook-events";

const base = {
	id: "sub_base",
	customerId: "cus_1",
	planVersionId: "pv_team",
	status: "ACTIVE",
	quantity: 1,
	currentPeriodStart: "2026-10-01T00:00:00.000Z",
	currentPeriodEnd: "2026-11-01T00:00:00.000Z",
	cancelAtPeriodEnd: false,
	trialEndsAt: null,
	canceledAt: null,
	createdAt: "2026-10-01T00:00:00.000Z",
	planVersion: { planId: "plan_team", plan: { key: "saas_team_monthly" } },
};

const rows = (apps: number) => [
	{ featureKey: "production_apps", allowed: true, reason: null, limit: apps, source: { plan: { planVersionId: "pv_team" } } },
];

const addonEvent = (change: string, createdAt = "2026-10-20T00:00:00.000Z", id = "evt_addon") =>
	({
		id,
		type: "subscription.updated",
		createdAt,
		data: {
			subscriptionId: "sub_base",
			customerId: "cus_1",
			change,
			addon: { attachmentId: "subadd_1", addonId: "addon_1", key: "extra_apps_monthly", quantity: 4, previousQuantity: 1 },
		},
	}) as never;

beforeEach(() => {
	jest.clearAllMocks();
	jest.spyOn(console, "error").mockImplementation(() => undefined);
	mockSubscriptions.length = 0;
	mockSubscriptions.push(base);
	mockDb.upserts = [];
	mockDb.limits = [];
	mockDb.plan = {
		organisationId: "org-1",
		plan: "team",
		status: "active",
		seats: 1,
		base316PlanVersionId: "pv_team",
		base316PlanKey: "saas_team_monthly",
		base316CustomerId: "cus_1",
		effectiveLimits: { productionApps: 4 },
		lastEventAt: null,
	};
});

describe("addonChange", () => {
	it("reads Base316's addon_* changes and names only Shield360's add-on keys", () => {
		expect(addonChange({ change: "addon_attached", addon: { key: "extra_apps_monthly", quantity: 2, previousQuantity: null } })).toEqual({
			change: "addon_attached",
			key: "extra_apps_monthly",
			quantity: 2,
			previousQuantity: null,
		});
		expect(addonChange({ change: "addon_removed", addon: { key: "somebody_elses", quantity: -3 } })).toMatchObject({ key: null, quantity: null });
		expect(addonChange({ change: "plan_changed" })).toBeNull();
		expect(addonChange({})).toBeNull();
	});

	it("handles entitlement.updated", () => {
		expect(EVENT_ACTIONS["entitlement.updated"]).toBe("entitlements");
	});
});

describe("subscription.updated with an addon change", () => {
	it.each(["addon_attached", "addon_quantity_changed", "addon_removed", "addon_removal_scheduled", "addon_quantity_change_scheduled", "addon_quantity_change_canceled"])(
		"%s re-reads the effective entitlements and stores the allowances",
		async (change) => {
			mockEntitlements.mockResolvedValue(rows(7));
			const outcome = await processEvent(addonEvent(change));
			expect(outcome).toMatchObject({ status: 200, organisationId: "org-1" });
			expect(mockEntitlements).toHaveBeenCalledWith("cus_1");
			expect(mockDb.limits.at(-1)?.effectiveLimits).toMatchObject({ productionApps: 7 });
			expect(mockClose).not.toHaveBeenCalled();
			expect(mockAudit).toHaveBeenCalledWith(
				expect.objectContaining({
					action: "organisation.allowances.change",
					metadata: expect.objectContaining({ change, addOn: "extra_apps_monthly", quantity: 4, previousQuantity: 1 }),
				}),
				expect.anything()
			);
		}
	);

	it("re-reads even when the delivery is older than the last event applied, without rewriting the subscription", async () => {
		mockDb.plan = { ...mockDb.plan!, lastEventAt: new Date("2026-10-25T00:00:00.000Z") };
		mockEntitlements.mockResolvedValue(rows(9));
		const outcome = await processEvent(addonEvent("addon_quantity_changed", "2026-10-20T00:00:00.000Z"));
		expect(outcome.action).toBe("allowances");
		expect(mockDb.upserts).toHaveLength(0);
		expect(mockDb.limits.at(-1)?.effectiveLimits).toMatchObject({ productionApps: 9 });
	});

	it("throws when Base316's entitlements cannot be read, so the event is redelivered", async () => {
		mockEntitlements.mockRejectedValue(new Error("Base316 /v1/customers/cus_1/entitlements failed: HTTP 503"));
		await expect(processEvent(addonEvent("addon_attached"))).rejects.toThrow(/503/);
		expect(mockDb.limits).toHaveLength(0);
	});

	it("leaves a non-addon change on the usual path", async () => {
		mockEntitlements.mockResolvedValue(rows(3));
		const outcome = await processEvent({ id: "evt_r", type: "subscription.updated", createdAt: "2026-10-20T00:00:00.000Z", data: { subscriptionId: "sub_base", change: "renewed" } } as never);
		expect(outcome.action).not.toBe("allowances");
		expect(mockAudit).not.toHaveBeenCalledWith(expect.objectContaining({ action: "organisation.allowances.change" }), expect.anything());
	});
});

describe("entitlement.updated", () => {
	const event = (data: Record<string, unknown>) => ({ id: "evt_ent", type: "entitlement.updated", createdAt: "2026-10-20T00:00:00.000Z", data }) as never;

	it("re-reads and stores the allowances, auditing a change", async () => {
		mockEntitlements.mockResolvedValue(rows(12));
		const outcome = await processEvent(event({ customerId: "cus_1", externalId: "org-1", subscriptionId: "sub_base", reason: "addon_attached" }));
		expect(outcome).toEqual({ status: 200, action: "allowances", organisationId: "org-1" });
		expect(mockDb.limits.at(-1)?.effectiveLimits).toMatchObject({ productionApps: 12 });
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "organisation.allowances.change" }), expect.anything());
		// Not a subscription event: the plan and lastEventAt are left alone.
		expect(mockDb.upserts).toHaveLength(0);
	});

	it("does not audit when nothing changed", async () => {
		mockDb.plan = {
			...mockDb.plan!,
			// SHIELD: uptime monitoring, hosted fair use, free app protection — a record written since those became allowances.
			effectiveLimits: { productionApps: 4, computers: 5, telemetrySpansPerMonth: 1_000_000, logGbPerMonth: 10, retentionDays: 30, uptimeMonitors: 10, platformAiTokensPerMonth: 20_000_000, protectionEventsPerMonth: 1_000_000, botCheckSites: 25, botCheckVerificationsPerMonth: 10_000_000 },
		};
		mockEntitlements.mockResolvedValue(rows(4));
		await processEvent(event({ customerId: "cus_1" }));
		expect(mockAudit).not.toHaveBeenCalled();
	});

	it("falls back to the record's customer, and refuses a malformed customer id", async () => {
		mockEntitlements.mockResolvedValue(rows(5));
		await processEvent(event({ customerId: "../cus 1" }));
		expect(mockEntitlements).toHaveBeenCalledWith("cus_1");
	});

	it("reads nothing for an organisation that is not on a SaaS tier", async () => {
		mockSubscriptions.length = 0;
		mockSubscriptions.push({ ...base, planVersion: { planId: "p", plan: { key: "enterprise" } } });
		const outcome = await processEvent(event({ customerId: "cus_1" }));
		expect(outcome.action).toBe("not-saas");
		expect(mockEntitlements).not.toHaveBeenCalled();
	});

	it("throws on a failed read, so Base316 retries", async () => {
		mockEntitlements.mockRejectedValue(new Error("HTTP 502"));
		await expect(processEvent(event({ customerId: "cus_1" }))).rejects.toThrow(/502/);
	});
});
