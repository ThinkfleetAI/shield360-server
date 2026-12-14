/**
 * @jest-environment node
 */

// SHIELD: product modules — the SaaS mapping: Base316 plan keys and add-on
// SKUs to modules, add-on subscriptions never deciding the plan, and an
// add-on's webhook never closing the organisation.

jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", secretKey: "sk-test" }),
	usesBase316: () => true,
}));

const mockDb = {
	plan: null as null | Record<string, unknown>,
	upserts: [] as Record<string, unknown>[],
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
		},
	},
}));
const mockSubscriptions: Record<string, unknown>[] = [];
jest.mock("@/lib/base316/api", () => ({
	...jest.requireActual("@/lib/base316/api"),
	getSubscription: jest.fn(async (id: string) => mockSubscriptions.find((s) => s.id === id) ?? null),
	listSubscriptions: jest.fn(async () => mockSubscriptions),
}));
jest.mock("@/lib/base316/webhooks", () => ({ organisationForEvent: jest.fn(async () => "org-1") }));
const mockClose = jest.fn(async () => ({ changed: true }));
jest.mock("@/lib/offboarding/lifecycle", () => ({ closeOrganisation: (...a: unknown[]) => mockClose(...(a as [])), reopenOrganisation: jest.fn(async () => false) }));
const mockAudit = jest.fn(async () => undefined);
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: (...a: unknown[]) => mockAudit(...(a as [])) }));

import { base316KeyTerms, isAddOnKey, modulesForSubscription, planForBase316Key, SOLD_FEATURES } from "@/lib/base316/plans";
import { currentSubscription, liveAddOns } from "@/lib/base316/plan-record";
import { processEvent } from "@/lib/base316/webhook-events";
import type { Base316Subscription } from "@/lib/base316/api";

const ALL = ["developer", "observability", "finance", "compliance", "security"];
const sub = (id: string, key: string, over: Partial<Base316Subscription> = {}): Base316Subscription =>
	({
		id,
		customerId: "cus_1",
		planVersionId: "pv",
		status: "ACTIVE",
		quantity: 5,
		currentPeriodStart: "2026-10-01T00:00:00.000Z",
		currentPeriodEnd: "2026-11-01T00:00:00.000Z",
		cancelAtPeriodEnd: false,
		trialEndsAt: null,
		canceledAt: null,
		createdAt: "2026-10-01T00:00:00.000Z",
		planVersion: { plan: { key } },
		...over,
	}) as Base316Subscription;

beforeEach(() => {
	mockDb.plan = null;
	mockDb.upserts = [];
	mockSubscriptions.length = 0;
	jest.clearAllMocks();
});

describe("the module catalog in plans.ts", () => {
	it("gives Personal (free) Developer and Observability", () => {
		expect(base316KeyTerms("personal")).toEqual({ kind: "plan", plan: "personal", modules: ["developer", "observability"], sku: null });
		expect(base316KeyTerms("free")).toMatchObject({ modules: ["developer", "observability"] });
	});

	it("keeps every module on the keys sold before modules, for subscriptions from before the cutoff", () => {
		const before = new Date("2026-09-01T00:00:00.000Z");
		for (const key of ["team", "team_monthly", "team_annual"]) {
			expect(base316KeyTerms(key, before)).toMatchObject({ modules: ALL });
			// A record written before the date was kept is an existing customer.
			expect(base316KeyTerms(key, null)).toMatchObject({ modules: ALL });
			expect(base316KeyTerms(key)).toMatchObject({ modules: ALL });
		}
		expect(base316KeyTerms("enterprise")).toMatchObject({ modules: ALL });
	});

	it("reads module SKUs and bundles on plan keys, with billing suffixes", () => {
		expect(base316KeyTerms("team_finance")).toEqual({ kind: "plan", plan: "team", modules: ["finance"], sku: "finance" });
		expect(base316KeyTerms("team_governance_annual")).toEqual({ kind: "plan", plan: "team", modules: ["compliance", "security"], sku: "governance" });
		expect(base316KeyTerms("enterprise_complete")).toEqual({ kind: "plan", plan: "enterprise", modules: ALL, sku: "complete" });
		expect(planForBase316Key("enterprise_security")).toBe("enterprise");
	});

	it("reads add-on SKUs, which never name a plan", () => {
		expect(base316KeyTerms("addon_finance_monthly")).toEqual({ kind: "addon", modules: ["finance"], sku: "finance" });
		expect(base316KeyTerms("addon_governance")).toEqual({ kind: "addon", modules: ["compliance", "security"], sku: "governance" });
		expect(isAddOnKey("addon_security")).toBe(true);
		expect(isAddOnKey("team")).toBe(false);
		expect(base316KeyTerms("addon_payroll")).toEqual({ kind: "unknown" });
	});

	it("grants every module for a paid key it does not know, as it treats it as Team", () => {
		expect(modulesForSubscription({ effectivePlan: "team", plan: "team", planKey: "team_mystery", addOns: [] }).modules).toEqual(ALL);
	});

	it("falls back to Personal's modules when the plan is paused or canceled, keeping live add-ons", () => {
		expect(modulesForSubscription({ effectivePlan: "personal", plan: "team", planKey: "team_complete", addOns: [{ key: "addon_finance", quantity: 3 }] })).toEqual({
			modules: ["developer", "observability", "finance"],
			seats: { finance: 3 },
		});
	});

	it("seats each module at the quantity of the SKU that counts it", () => {
		// team_finance: quantity is monitored employees.
		expect(modulesForSubscription({ effectivePlan: "team", plan: "team", planKey: "team_finance_monthly", addOns: [], quantity: 400 }).seats).toEqual({ finance: 400 });
		// Complete counts monitored employees; its developers are an addon_developer subscription.
		expect(
			modulesForSubscription({ effectivePlan: "team", plan: "team", planKey: "team_complete_annual", addOns: [{ key: "addon_developer_annual", quantity: 12 }], quantity: 300 }).seats
		).toEqual({ developer: 12, finance: 300, security: 300 });
		// Compliance is per organisation: never seats.
		expect(modulesForSubscription({ effectivePlan: "team", plan: "team", planKey: "team_compliance_annual", addOns: [{ key: "addon_compliance_annual", quantity: 1 }], quantity: 1 }).seats).toEqual({});
		// A plain Team key's quantity is members, not module seats.
		expect(modulesForSubscription({ effectivePlan: "team", plan: "team", planKey: "team", addOns: [], quantity: 5 }).seats).toEqual({});
	});

	it("places every sold feature in a module or core", () => {
		for (const feature of SOLD_FEATURES) expect([...ALL, "core"]).toContain(feature.module);
		expect(SOLD_FEATURES.find((f) => f.id === "legal_hold")?.module).toBe("compliance");
		expect(SOLD_FEATURES.find((f) => f.id === "sensitive_value_reveal")?.module).toBe("security");
	});
});

describe("subscriptions", () => {
	it("never lets an add-on decide the plan", () => {
		const base = sub("sub_base", "team_security", { createdAt: "2026-09-01T00:00:00.000Z" });
		const addOn = sub("sub_add", "addon_finance", { createdAt: "2026-10-05T00:00:00.000Z" });
		expect(currentSubscription([base, addOn])?.id).toBe("sub_base");
	});

	it("keeps only live add-ons, dunning included", () => {
		const addOns = liveAddOns([
			sub("a", "addon_finance"),
			sub("b", "addon_compliance", { status: "PAST_DUE" }),
			sub("c", "addon_security", { status: "CANCELED" }),
			sub("d", "addon_developer", { status: "PAUSED" }),
			sub("e", "team"),
		]);
		expect(addOns.map((a) => a.key)).toEqual(["addon_compliance", "addon_finance"]);
	});
});

describe("Base316 webhooks for add-ons", () => {
	it("records the customer's live add-ons and never closes the organization when one is canceled", async () => {
		mockDb.plan = { organisationId: "org-1", plan: "team", status: "active", addOns: [{ key: "addon_finance" }] };
		mockSubscriptions.push(sub("sub_base", "team_security"), sub("sub_add", "addon_finance", { status: "CANCELED" }));
		const outcome = await processEvent({ id: "evt_1", type: "subscription.canceled", data: { subscriptionId: "sub_add", customerId: "cus_1" } } as never);
		expect(outcome).toMatchObject({ status: 200, action: "add-ons" });
		expect(mockClose).not.toHaveBeenCalled();
		expect(mockDb.upserts.at(-1)).toEqual({ addOns: [] });
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "organisation.modules.change" }), expect.anything());
	});
});
