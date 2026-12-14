/**
 * @jest-environment node
 *
 * SHIELD: plans (SaaS module add-ons, "Phase G", OWNER: 2026-11-03) — the
 * hosted base tiers sell the developer and observability tools only; Cost,
 * Compliance and Security are module add-ons (Base316 addons on the one
 * subscription, flat, quantity 1) plus the Governance bundle. What an addon
 * grants is read from Base316's effective entitlements (`source.addons`),
 * never from a plan version that still lists a module. A Team or Business
 * subscription created before the SaaS cutoff keeps what its tier granted.
 */
jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", secretKey: "sk-test" }),
	usesBase316: () => true,
}));

const organisationPlan = { findUnique: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() };
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { get organisationPlan() { return organisationPlan; } } }));

import { saasAddonCreateBody, saasAddons, saasFeatures, saasPlans } from "@/lib/base316/catalogue";
import {
	SAAS_ADD_ONS,
	SAAS_LEGACY_MODULES_CUTOFF,
	SAAS_LEGACY_TIER_MODULES,
	SAAS_MODULE_ADD_ONS,
	SAAS_TIERS,
	SAAS_TIER_MODULES,
	addOnModulesFromEntitlements,
	base316KeyTerms,
	isAddOnKey,
	isSaasExtraKey,
	modulesForSubscription,
	readStoredAddOnModules,
	saasAddOnOf,
	saasLegacyModulesCutoff,
	saasModuleAddOnOf,
	saasTierModules,
	type Base316FeatureEvaluation,
} from "@/lib/base316/plans";
import { liveAddOns, readEffectiveLimits, resetPlanRecordState, snapshotOf } from "@/lib/base316/plan-record";
import { addOnQuantityFor } from "@/lib/base316/purchase";
import type { Base316Subscription } from "@/lib/base316/api";

const BEFORE = new Date("2026-11-01T00:00:00.000Z");
const AFTER = new Date("2026-11-10T00:00:00.000Z");
const sorted = (ids: readonly string[]) => [...ids].sort();

beforeEach(() => {
	jest.clearAllMocks();
	resetPlanRecordState();
	delete process.env.SHIELD360_SAAS_LEGACY_PLAN_CUTOFF;
	jest.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("tiers", () => {
	it("grant only the developer and observability tools; Business keeps single sign-on", () => {
		for (const tier of ["free", "team", "business"] as const) expect(sorted(SAAS_TIER_MODULES[tier])).toEqual(["developer", "observability"]);
		expect(SAAS_TIERS.business.features).toContain("single_sign_on");
		expect([SAAS_TIERS.free.monthlyBase, SAAS_TIERS.team.monthlyBase, SAAS_TIERS.business.monthlyBase]).toEqual([0, 49, 299]);
	});

	it("put no module feature but the tier's own on the Base316 plans", () => {
		for (const plan of saasPlans()) {
			const modules = plan.entitlements.map((e) => e.feature).filter((f) => f.startsWith("module_"));
			expect(sorted(modules)).toEqual(["module_developer", "module_observability"]);
		}
	});
});

describe("grandfathering", () => {
	it("keeps Team's Finance and Business's Finance, Security and Compliance before the cutoff", () => {
		expect(base316KeyTerms("saas_team_monthly", BEFORE)).toMatchObject({ kind: "plan", modules: SAAS_LEGACY_TIER_MODULES.team });
		expect(sorted(SAAS_LEGACY_TIER_MODULES.team)).toEqual(["developer", "finance", "observability"]);
		expect(sorted(SAAS_LEGACY_TIER_MODULES.business)).toEqual(["compliance", "developer", "finance", "observability", "security"]);
		expect(base316KeyTerms("saas_business_annual", BEFORE)).toMatchObject({ modules: SAAS_LEGACY_TIER_MODULES.business });
	});

	it("gives a subscription created since only the tier's modules", () => {
		expect(base316KeyTerms("saas_team_monthly", AFTER)).toMatchObject({ modules: SAAS_TIER_MODULES.team });
		expect(base316KeyTerms("saas_business_monthly", AFTER)).toMatchObject({ modules: SAAS_TIER_MODULES.business });
		expect(base316KeyTerms("saas_business_monthly", new Date(SAAS_LEGACY_MODULES_CUTOFF))).toMatchObject({ modules: SAAS_TIER_MODULES.business });
	});

	it("treats an unknown creation date as before (never takes away what was sold)", () => {
		expect(saasTierModules("business", null)).toBe(SAAS_LEGACY_TIER_MODULES.business);
		expect(saasTierModules("team")).toBe(SAAS_LEGACY_TIER_MODULES.team);
		// Free granted the same before and after.
		expect(sorted(saasTierModules("free", null))).toEqual(sorted(saasTierModules("free", AFTER)));
	});

	it("has its own cutoff, 2026-11-05 by default, set by SHIELD360_SAAS_LEGACY_PLAN_CUTOFF", () => {
		expect(saasLegacyModulesCutoff({}).toISOString()).toBe("2026-11-05T00:00:00.000Z");
		expect(saasLegacyModulesCutoff({ SHIELD360_SAAS_LEGACY_PLAN_CUTOFF: "2026-11-12" }).toISOString()).toBe("2026-11-12T00:00:00.000Z");
		expect(saasLegacyModulesCutoff({ SHIELD360_SAAS_LEGACY_PLAN_CUTOFF: "2026-11-06T15:30:00Z" }).toISOString()).toBe("2026-11-06T15:30:00.000Z");
		expect(saasLegacyModulesCutoff({ SHIELD360_SAAS_LEGACY_PLAN_CUTOFF: "soon" }).toISOString()).toBe("2026-11-05T00:00:00.000Z");
		// The older plain-Team cutoff is not this one.
		expect(saasLegacyModulesCutoff({ SHIELD360_LEGACY_PLAN_CUTOFF: "2030-01-01" }).toISOString()).toBe("2026-11-05T00:00:00.000Z");
		process.env.SHIELD360_SAAS_LEGACY_PLAN_CUTOFF = "2026-11-20";
		expect(base316KeyTerms("saas_team_monthly", AFTER)).toMatchObject({ modules: SAAS_LEGACY_TIER_MODULES.team });
	});
});

describe("module add-on keys", () => {
	it("read extra_<module add-on>_<interval>, and nothing else", () => {
		expect(saasModuleAddOnOf("extra_cost_monthly")).toEqual({ addOn: "cost", interval: "monthly" });
		expect(saasModuleAddOnOf("EXTRA_Governance_Annual")).toEqual({ addOn: "governance", interval: "annual" });
		for (const key of ["extra_finance_monthly", "extra_cost", "addon_security_monthly", "extra_apps_monthly", "saas_team_monthly", ""]) {
			expect(saasModuleAddOnOf(key)).toBeNull();
		}
		expect(saasAddOnOf("extra_cost_monthly")).toBeNull();
		expect(isSaasExtraKey("extra_security_annual")).toBe(true);
		expect(isSaasExtraKey("extra_spans_annual")).toBe(true);
		expect(isAddOnKey("extra_compliance_monthly")).toBe(true);
	});

	it("are module add-ons in base316KeyTerms, selling their modules", () => {
		expect(base316KeyTerms("extra_cost_monthly")).toEqual({ kind: "module", modules: ["finance"], addOn: "cost", interval: "monthly" });
		expect(base316KeyTerms("extra_governance_annual")).toMatchObject({ kind: "module", addOn: "governance" });
		expect(sorted(SAAS_MODULE_ADD_ONS.governance.modules)).toEqual(["compliance", "finance", "security"]);
	});

	it("are priced Engineering $49, Security $149, Finance $49, Compliance & Risk $199, All four $359; the legacy Compliance $99 and Governance $249 stay readable", () => {
		expect(Object.fromEntries(Object.entries(SAAS_MODULE_ADD_ONS).map(([k, v]) => [k, v.monthly]))).toEqual({
			engineering: 49,
			security: 149,
			cost: 49,
			compliance_risk: 199,
			bundle_all: 359,
			compliance: 99,
			governance: 249,
			// SHIELD: security-first pricing — the plugins; the bundle is exactly 20% off $297.
			plugin_engineering: 49,
			plugin_finance: 49,
			plugin_compliance_risk: 199,
			plugin_bundle: 237.6,
		});
		// The usage cuts.
		expect(SAAS_ADD_ONS.spans.monthlyPerUnit).toBe(1);
		expect(SAAS_ADD_ONS.logs.monthlyPerUnit).toBe(5);
		expect(SAAS_ADD_ONS.apps.monthlyPerUnit).toBe(19);
		expect(SAAS_ADD_ONS.computers.monthlyPerUnit).toBe(7);
	});

	it("are bought at quantity 1 only; quantity add-ons 1 to the maximum", () => {
		expect(addOnQuantityFor("extra_cost_monthly", 1)).toBe(1);
		for (const q of [0, 2, "1", 1.5, null]) expect(addOnQuantityFor("extra_cost_monthly", q)).toBeNull();
		expect(addOnQuantityFor("extra_apps_monthly", 4)).toBe(4);
		expect(addOnQuantityFor("extra_apps_monthly", 0)).toBeNull();
	});
});

describe("the catalog", () => {
	const addons = saasAddons();
	const byKey = (key: string) => addons.find((a) => a.key === key)!;

	it("sells each module add-on flat, monthly and annual (ten months), on Team and Business only", () => {
		expect(byKey("extra_cost_monthly")).toMatchObject({ model: "FLAT", amount: "49", interval: "MONTH", selfServe: true, kind: "RECURRING" });
		expect(byKey("extra_cost_annual")).toMatchObject({ model: "FLAT", amount: "490", interval: "YEAR" });
		expect(byKey("extra_compliance_risk_monthly").amount).toBe("199");
		expect(byKey("extra_security_annual").amount).toBe("1490");
		expect(byKey("extra_bundle_all_monthly").amount).toBe("359");
		expect(byKey("extra_engineering_annual").amount).toBe("490");
		expect(byKey("extra_security_monthly").planKeys).toEqual(["saas_team_monthly", "saas_business_monthly"]);
		expect(byKey("extra_bundle_all_annual").planKeys).toEqual(["saas_team_annual", "saas_business_annual"]);
		// SHIELD: four-pillar billing — the legacy add-ons are archived in Base316, never created again.
		expect(byKey("extra_compliance_monthly")).toBeUndefined();
		expect(byKey("extra_governance_monthly")).toBeUndefined();
		expect(addons.some((a) => a.planKeys.includes("saas_free"))).toBe(false);
	});

	it("enables the modules' features, and Base316's body carries their ids", () => {
		expect(byKey("extra_cost_monthly").entitlements).toEqual([{ feature: "module_finance", enabled: true }]);
		expect(sorted(byKey("extra_bundle_all_monthly").entitlements.map((e) => e.feature))).toEqual([
			"module_compliance",
			"module_developer",
			"module_finance",
			"module_observability",
			"module_security",
		]);
		expect(sorted(byKey("extra_engineering_monthly").entitlements.map((e) => e.feature))).toEqual(["module_developer", "module_observability"]);
		const featureIds = Object.fromEntries(saasFeatures().map((f) => [f.key, `feat_${f.key}`]));
		const planIds = Object.fromEntries(saasPlans().map((p) => [p.key, `plan_${p.key}`]));
		const body = saasAddonCreateBody(byKey("extra_security_monthly"), featureIds, planIds);
		expect(body).toMatchObject({
			key: "extra_security_monthly",
			model: "FLAT",
			amount: "149",
			planIds: ["plan_saas_team_monthly", "plan_saas_business_monthly"],
			entitlements: [{ featureId: "feat_module_security", enabled: true }],
		});
	});
});

describe("modules from Base316's entitlements", () => {
	const row = (featureKey: string, source: Base316FeatureEvaluation["source"], allowed = true): Base316FeatureEvaluation => ({
		featureKey,
		allowed,
		reason: allowed ? null : "ENTITLEMENT_REQUIRED",
		limit: null,
		source,
	});
	const byAddOn = { plan: { planKey: "saas_team_monthly", listed: false }, addons: { granted: true, limit: null } };
	const byPlan = { plan: { planKey: "saas_team_monthly", listed: true }, addons: null };

	it("grants a module an addon grants", () => {
		expect(addOnModulesFromEntitlements([row("module_finance", byAddOn), row("module_security", byAddOn)])).toEqual(["finance", "security"]);
	});

	it("ignores a module only the plan version lists (an old Team version listing Finance)", () => {
		expect(addOnModulesFromEntitlements([row("module_finance", byPlan), row("module_developer", byPlan)])).toEqual([]);
	});

	it("reads a Base316 that does not say where a grant came from: allowed and not on the plan", () => {
		expect(addOnModulesFromEntitlements([row("module_compliance", { plan: { listed: false } })])).toEqual(["compliance"]);
		expect(addOnModulesFromEntitlements([row("module_compliance", { plan: { listed: true } })])).toEqual([]);
	});

	it("ignores refusals, unknown modules and other features", () => {
		expect(addOnModulesFromEntitlements([row("module_finance", byAddOn, false), row("module_billing", byAddOn), row("computers", byAddOn)])).toEqual([]);
	});

	it("reads the stored list, dropping junk", () => {
		expect(readStoredAddOnModules({ addOnModules: ["security", "nope", 3] })).toEqual(["security"]);
		expect(readStoredAddOnModules({ productionApps: 3 })).toEqual([]);
		expect(readStoredAddOnModules(null)).toEqual([]);
		expect(readStoredAddOnModules(["finance"])).toEqual([]);
	});
});

describe("what an organisation holds", () => {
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
			base316SubscriptionCreatedAt: AFTER,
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

	it("is the tier's modules plus the add-ons' on a new subscription", () => {
		expect(sorted(snapshotOf(record()).modules)).toEqual(["developer", "observability"]);
		const withCost = snapshotOf(record({ effectiveLimits: { productionApps: 3, addOnModules: ["finance"] } }));
		expect(sorted(withCost.modules)).toEqual(["developer", "finance", "observability"]);
		expect(withCost.addOnModules).toEqual(["finance"]);
	});

	it("keeps the legacy modules on a grandfathered subscription", () => {
		const business = snapshotOf(record({ base316PlanKey: "saas_business_monthly", base316SubscriptionCreatedAt: BEFORE }));
		expect(sorted(business.modules)).toEqual(["compliance", "developer", "finance", "observability", "security"]);
	});

	it("drops the add-ons' modules once the subscription lapses", () => {
		const lapsed = snapshotOf(record({ status: "paused", effectiveLimits: { addOnModules: ["security", "compliance"] } }));
		expect(lapsed.modules).not.toContain("security");
		expect(lapsed.addOnModules).toEqual([]);
		expect(
			modulesForSubscription({ effectivePlan: "personal", plan: "team", planKey: "saas_team_monthly", addOns: [], addOnModules: ["security"] }).modules
		).not.toContain("security");
	});

	it("never tracks a module add-on as an add-on subscription", () => {
		const sub = (key: string) =>
			({ id: `sub_${key}`, customerId: "cus_1", status: "ACTIVE", quantity: 1, createdAt: "2026-11-06T00:00:00Z", planVersion: { plan: { key } } }) as Base316Subscription;
		expect(liveAddOns([sub("extra_cost_monthly"), sub("addon_security_monthly")]).map((a) => a.key)).toEqual(["addon_security_monthly"]);
	});

	it("stores the modules Base316 says the addons grant, beside the allowances", async () => {
		global.fetch = jest.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				data: [
					{ featureKey: "production_apps", allowed: true, reason: null, limit: 3, source: { plan: { planVersionId: "pv_team_2", listed: true }, addons: null } },
					{ featureKey: "module_finance", allowed: true, reason: null, limit: null, source: { plan: { planVersionId: "pv_team_2", listed: true }, addons: null } },
					{ featureKey: "module_security", allowed: true, reason: null, limit: null, source: { plan: { planVersionId: "pv_team_2", listed: false }, addons: { granted: true, limit: null } } },
				],
			}),
		})) as unknown as typeof fetch;
		const base = {
			id: "sub_base",
			customerId: "cus_1",
			planVersionId: "pv_team_2",
			status: "ACTIVE",
			quantity: 1,
			createdAt: AFTER.toISOString(),
			planVersion: { plan: { key: "saas_team_monthly" } },
		} as Base316Subscription;
		await expect(readEffectiveLimits("org-1", "cus_1", [base])).resolves.toBe(true);
		const { data } = organisationPlan.updateMany.mock.calls[0][0];
		expect(data.effectiveLimits).toMatchObject({ productionApps: 3, addOnModules: ["security"] });
	});
});
