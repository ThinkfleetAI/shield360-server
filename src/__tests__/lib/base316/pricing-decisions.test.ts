/**
 * @jest-environment node
 */

// SHIELD: product modules — the 2026-10 commercial decisions in the plan
// catalogue: plain Team keys grant every module only to subscriptions created
// before the cutoff, the plan record keeps when its subscription was created,
// and the Base316 catalogue (module SKUs, bundles, add-ons, coupons) is built
// from the list prices.

jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", secretKey: "sk-test" }),
	usesBase316: () => true,
}));
const mockDb = { plan: null as null | Record<string, unknown>, upserts: [] as Record<string, unknown>[] };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisationPlan: {
			findUnique: jest.fn(async () => mockDb.plan),
			upsert: jest.fn(async (args: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
				mockDb.upserts.push(args.update);
				mockDb.plan = { ...(mockDb.plan || args.create), ...args.update };
				return mockDb.plan;
			}),
		},
	},
}));

import {
	LEGACY_MODULES_CUTOFF,
	MODULE_LIST_PRICES,
	PARTNER_DISCOUNT_PERCENT,
	base316KeyTerms,
	isLegacySubscription,
	legacyModulesCutoff,
	modulesForSubscription,
} from "@/lib/base316/plans";
import { applySubscription, snapshotOf } from "@/lib/base316/plan-record";
import { catalogueCoupons, cataloguePlans, planCreateBody, skuPrices } from "@/lib/base316/catalogue";
import type { Base316Subscription } from "@/lib/base316/api";
import type { OrganisationPlan } from "@prisma/client";

const ALL = ["developer", "observability", "finance", "compliance", "security"];
const cutoff = new Date(LEGACY_MODULES_CUTOFF);
const day = 86_400_000;

beforeEach(() => {
	mockDb.plan = null;
	mockDb.upserts = [];
});

describe("plain Team keys after module SKUs (decision 3)", () => {
	it("grants every module to a subscription created before the cutoff, and Developer to one created since", () => {
		expect(base316KeyTerms("team_monthly", new Date(cutoff.getTime() - day))).toMatchObject({ modules: ALL });
		expect(base316KeyTerms("team_monthly", cutoff)).toMatchObject({ modules: ["developer"] });
		expect(base316KeyTerms("team", new Date(cutoff.getTime() + 30 * day))).toMatchObject({ modules: ["developer"] });
	});

	it("leaves module SKUs, Enterprise and Personal as they were", () => {
		const after = new Date(cutoff.getTime() + day);
		expect(base316KeyTerms("team_finance", after)).toMatchObject({ modules: ["finance"] });
		expect(base316KeyTerms("enterprise", after)).toMatchObject({ modules: ALL });
		expect(base316KeyTerms("personal", after)).toMatchObject({ modules: ["developer", "observability"] });
	});

	it("treats an unknown creation date as an existing customer", () => {
		expect(isLegacySubscription(null)).toBe(true);
		expect(isLegacySubscription(new Date("nonsense"))).toBe(true);
	});

	it("can move the cutoff by configuration", () => {
		expect(legacyModulesCutoff({}).toISOString()).toBe(LEGACY_MODULES_CUTOFF);
		expect(legacyModulesCutoff({ SHIELD360_LEGACY_PLAN_CUTOFF: "2026-11-02" }).toISOString()).toBe("2026-11-02T00:00:00.000Z");
		expect(legacyModulesCutoff({ SHIELD360_LEGACY_PLAN_CUTOFF: "2026-11-02T15:30:00Z" }).toISOString()).toBe("2026-11-02T15:30:00.000Z");
		expect(legacyModulesCutoff({ SHIELD360_LEGACY_PLAN_CUTOFF: "soon" }).toISOString()).toBe(LEGACY_MODULES_CUTOFF);
	});

	it("keeps add-ons on top of a new plain Team subscription", () => {
		const after = new Date(cutoff.getTime() + day);
		expect(
			modulesForSubscription({ effectivePlan: "team", plan: "team", planKey: "team", addOns: [{ key: "addon_security_annual", quantity: 40 }], subscribedAt: after }).modules
		).toEqual(["developer", "observability", "security"]);
	});
});

describe("the plan record keeps when its subscription was created", () => {
	const sub = (createdAt: string): Base316Subscription =>
		({
			id: "sub_1",
			customerId: "cus_1",
			planVersionId: "pv",
			status: "ACTIVE",
			quantity: 5,
			currentPeriodStart: "2026-10-01T00:00:00.000Z",
			currentPeriodEnd: "2026-11-01T00:00:00.000Z",
			cancelAtPeriodEnd: false,
			trialEndsAt: null,
			canceledAt: null,
			createdAt,
			planVersion: { plan: { key: "team_monthly" } },
		}) as Base316Subscription;

	it("so a new plain-key sale is Developer and an old one keeps everything", async () => {
		const { record } = await applySubscription("org-1", sub(new Date(cutoff.getTime() + day).toISOString()));
		expect(mockDb.upserts.at(-1)).toMatchObject({ base316SubscriptionCreatedAt: new Date(cutoff.getTime() + day) });
		expect(snapshotOf(record as OrganisationPlan).modules).toEqual(["developer", "observability"]);

		mockDb.plan = null;
		const old = await applySubscription("org-2", sub("2025-03-01T00:00:00.000Z"));
		expect(snapshotOf(old.record as OrganisationPlan).modules).toEqual(ALL);
	});

	it("and an existing record without the date keeps every module (nothing changes on deploy)", () => {
		const record = { organisationId: "org-3", plan: "team", status: "active", seats: 5, base316PlanKey: "team_annual", base316SubscriptionCreatedAt: null, addOns: null, limitOverrides: null } as unknown as OrganisationPlan;
		expect(snapshotOf(record).modules).toEqual(ALL);
	});
});

describe("list prices and the Base316 catalog (decision 7)", () => {
	const plans = cataloguePlans();
	const byKey = (key: string) => plans.find((p) => p.key === key)!;

	it("prices the modules as decided", () => {
		expect(MODULE_LIST_PRICES.developer).toMatchObject({ perUnitMonthly: 25, annualMonths: 10 });
		expect(MODULE_LIST_PRICES.finance).toMatchObject({ perUnitMonthly: 3, minimumMonthly: 750 });
		expect(MODULE_LIST_PRICES.security).toMatchObject({ perUnitMonthly: 5 });
		expect(MODULE_LIST_PRICES.compliance).toMatchObject({ flatAnnual: 20_000, intervals: ["annual"] });
		expect(PARTNER_DISCOUNT_PERCENT).toBe(25);
	});

	it("sells Developer per developer, annual at ten months", () => {
		expect(byKey("team_developer_monthly")).toMatchObject({ interval: "MONTH", quantityUnit: "developer", prices: [{ model: "PER_UNIT", amount: "25" }] });
		expect(byKey("enterprise_developer_annual")).toMatchObject({ interval: "YEAR", prices: [{ model: "PER_UNIT", amount: "250" }] });
	});

	it("sells Finance per monitored employee with a $750 a month ($9,000 a year) minimum", () => {
		expect(skuPrices("finance", "monthly")).toEqual([
			{ model: "TIERED_GRADUATED", tiers: [{ upTo: 250, flatAmount: "750", unitAmount: "0" }, { upTo: null, unitAmount: "3" }] },
		]);
		expect(skuPrices("finance", "annual")).toEqual([
			{ model: "TIERED_GRADUATED", tiers: [{ upTo: 250, flatAmount: "9000", unitAmount: "0" }, { upTo: null, unitAmount: "36" }] },
		]);
	});

	it("sells Security per monitored employee and Compliance flat per organization, annual only", () => {
		expect(skuPrices("security", "monthly")).toEqual([{ model: "PER_UNIT", amount: "5" }]);
		expect(byKey("team_compliance_annual")).toMatchObject({ quantityUnit: null, prices: [{ model: "FLAT", amount: "20000" }] });
		expect(plans.find((p) => p.key === "team_compliance_monthly")).toBeUndefined();
	});

	it("takes 15% off Governance and 22% off Complete", () => {
		// Compliance 20,000 + Security 60 per employee a year, less 15%.
		expect(skuPrices("governance", "annual")).toEqual([
			{ model: "FLAT", amount: "17000" },
			{ model: "PER_UNIT", amount: "51" },
		]);
		// Compliance 20,000, Finance (minimum 250 employees) and Security, less 22%;
		// developers come on an addon_developer subscription with the bundle's coupon.
		expect(skuPrices("complete", "annual")).toEqual([
			{ model: "FLAT", amount: "15600" },
			{ model: "TIERED_GRADUATED", tiers: [{ upTo: 250, flatAmount: "7020", unitAmount: "46.80" }, { upTo: null, unitAmount: "74.88" }] },
		]);
		expect(plans.some((p) => p.key.startsWith("team_governance_monthly"))).toBe(false);
	});

	it("makes a plan per tier, SKU and interval, every key readable by plans.ts", () => {
		expect(plans).toHaveLength(27);
		for (const plan of plans) {
			const terms = base316KeyTerms(plan.key);
			expect(terms.kind).not.toBe("unknown");
			expect(plan.key).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
			expect(plan.key.length).toBeLessThanOrEqual(64);
		}
		expect(base316KeyTerms("addon_security_annual")).toMatchObject({ kind: "addon", modules: ["security"] });
		expect(planCreateBody(byKey("addon_finance_monthly"), false)).toEqual({
			key: "addon_finance_monthly",
			name: expect.any(String),
			description: expect.any(String),
			currency: "USD",
			interval: "MONTH",
			intervalCount: 1,
			prices: skuPrices("finance", "monthly"),
			publish: false,
		});
	});

	it("defines the design-partner coupons as half off the first year, and the Complete developers' discount", () => {
		const coupons = catalogueCoupons();
		expect(coupons).toEqual([
			expect.objectContaining({ code: "S360-DESIGN-PARTNER-MONTHLY", percentOff: 50, duration: "REPEATING", durationInPeriods: 12 }),
			expect.objectContaining({ code: "S360-DESIGN-PARTNER-ANNUAL", percentOff: 50, duration: "REPEATING", durationInPeriods: 1 }),
			expect.objectContaining({ code: "S360-COMPLETE-DEVELOPERS", percentOff: 22, duration: "FOREVER" }),
		]);
		for (const coupon of coupons) expect(coupon.code).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
	});
});
