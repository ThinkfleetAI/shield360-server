/**
 * SHIELD: security-first pricing (OWNER 2026-11-20) — the plans and their
 * allowances, the plugins and the bundle's price and exclusivity, red team on
 * Business and up, grandfathered legacy keys still resolving, the annual
 * allowance math on the metered versions, the standalone products, and
 * metering in SaaS (per catalog) and self-hosted (never).
 */
import {
	COVERED_TYPES,
	COVERED_TYPE_ORDER,
	EDGE_MARKETPLACE_PLAN_KEY,
	PLUGIN_BUNDLE_MONTHLY,
	SAAS_ALLOWANCES,
	SAAS_MODULE_ADD_ONS,
	SECURITY_ALLOWANCES,
	SECURITY_TIERS,
	base316KeyTerms,
	bundleConflicts,
	isPluginKey,
	limitsFor,
	planIncludes,
	saasAddOnOf,
	saasCatalogOf,
	saasModuleAddOnOf,
	saasTierOf,
	securityPricingCutoff,
	standaloneOf,
} from "@/lib/base316/plans";
import {
	LEGACY_FOUR_PILLAR_ADD_ON_KEYS,
	LEGACY_SAAS_PLAN_KEYS,
	SECURITY_VERSION_PLAN_KEYS,
	marketplacePlan,
	marketplaceVersionBody,
	securityAddons,
	securityPlans,
	securityVersionBody,
	standalonePlans,
} from "@/lib/base316/catalogue";
import { snapshotOf } from "@/lib/base316/plan-record";
import { billedForUsage, metersToReport, reportPillarUsageToBase316 } from "@/lib/billing/usage-recorder";
import { buildPillarUsageView } from "@/lib/billing/pillars";
import { resourceForDeviceKind } from "@/lib/billing/limits";

const record = (overrides: Record<string, unknown> = {}) =>
	({
		organisationId: "org-1",
		plan: "personal",
		status: "active",
		seats: null,
		currentPeriodEnd: null,
		trialEndsAt: null,
		cancelAtPeriodEnd: false,
		base316SubscriptionId: null,
		base316PlanVersionId: null,
		base316PlanKey: null,
		base316SubscriptionCreatedAt: null,
		base316CustomerId: null,
		base316OrganizationId: null,
		limitOverrides: null,
		addOns: null,
		effectiveLimits: null,
		lastEventAt: null,
		lastActivityAt: null,
		idleWarnedAt: null,
		createdAt: new Date("2026-11-01T00:00:00Z"),
		updatedAt: new Date("2026-11-01T00:00:00Z"),
		...overrides,
	}) as any;

describe("plans and allowances", () => {
	it("prices Free $0, Team $199 and Business $499, monthly and annual (ten months)", () => {
		const plans = securityPlans();
		expect(plans.map((p) => p.key)).toEqual(["security_free", "security_team_monthly", "security_team_annual", "security_business_monthly", "security_business_annual"]);
		const price = (key: string) => plans.find((p) => p.key === key)!.prices.map((p) => ("amount" in p ? p.amount : ""));
		expect(price("security_free")).toEqual([]);
		expect(price("security_team_monthly")).toEqual(["199"]);
		expect(price("security_business_monthly")).toEqual(["499"]);
		expect(price("security_business_annual")).toEqual(["4990"]);
		expect(plans.filter((p) => p.trial).every((p) => p.trial!.fallbackKey === "security_free")).toBe(true);
	});

	it("covers the approved quantities per tier", () => {
		const covered = (tier: "free" | "team" | "business") => COVERED_TYPE_ORDER.map((type) => SECURITY_ALLOWANCES[tier][COVERED_TYPES[type].allowance]);
		// protected apps, computers, hosts, mailboxes, Edge instances, AI agents
		expect(covered("free")).toEqual([1, 3, 1, 0, 0, 2]);
		expect(covered("team")).toEqual([3, 25, 5, 25, 1, 10]);
		expect(covered("business")).toEqual([10, 100, 20, 100, 3, 50]);
		expect(SECURITY_TIERS.business.features).toEqual(expect.arrayContaining(["single_sign_on", "red_team"]));
	});

	it("sells one add-on per covered type at the overage price, on Team and Business only", () => {
		const addons = securityAddons().filter((a) => saasAddOnOf(a.key));
		const monthly = Object.fromEntries(addons.filter((a) => a.interval === "MONTH").map((a) => [a.key, a.amount]));
		expect(monthly).toEqual({
			extra_sec_apps_monthly: "19",
			extra_sec_computers_monthly: "5",
			extra_sec_hosts_monthly: "9",
			extra_sec_mailboxes_monthly: "2",
			extra_sec_edge_monthly: "99",
			extra_sec_agents_monthly: "4",
		});
		expect(addons.every((a) => a.planKeys.every((k) => k.startsWith("security_team_") || k.startsWith("security_business_")))).toBe(true);
	});

	it("reads the security keys as the Security module, mapped to the plan their limits follow", () => {
		expect(saasTierOf("security_team_annual")).toEqual({ tier: "team", interval: "annual", catalog: "security" });
		expect(saasTierOf("security_free")).toEqual({ tier: "free", interval: "monthly", catalog: "security" });
		const terms = base316KeyTerms("security_business_monthly");
		expect(terms).toMatchObject({ kind: "plan", plan: "team", modules: ["security"], saasTier: "business", saasCatalog: "security" });
		expect(base316KeyTerms("security_free")).toMatchObject({ plan: "personal", modules: ["security"] });
	});

	it("applies the security Free's caps with no subscription once the cutoff is set, and the legacy Free before it", () => {
		const env = { SHIELD360_SECURITY_PRICING_CUTOFF: "2026-11-20" };
		expect(securityPricingCutoff({})).toBeNull();
		expect(saasCatalogOf(null, new Date("2026-11-21T00:00:00Z"), env)).toBe("security");
		expect(saasCatalogOf(null, new Date("2026-11-19T00:00:00Z"), env)).toBe("legacy");
		expect(saasCatalogOf(null, new Date("2026-11-21T00:00:00Z"), {})).toBe("legacy");
		const free = limitsFor({ plan: "personal", saasCatalog: "security" });
		expect([free.productionApps, free.devices, free.hosts, free.mailboxes, free.edgeInstances, free.aiAgents]).toEqual([1, 3, 1, 0, 0, 2]);
		const legacy = limitsFor({ plan: "personal" });
		expect([legacy.devices, legacy.hosts, legacy.mailboxes, legacy.aiAgents]).toEqual([SAAS_ALLOWANCES.free.computers, null, null, null]);
	});

	it("gives Free on the security catalog the Security module, never the legacy Free's", () => {
		const prior = process.env.SHIELD360_SECURITY_PRICING_CUTOFF;
		process.env.SHIELD360_SECURITY_PRICING_CUTOFF = "2026-10-01";
		try {
			const snapshot = snapshotOf(record());
			expect(snapshot.saasCatalog).toBe("security");
			expect(snapshot.modules).toEqual(["security"]);
			expect(snapshot.limits.aiAgents).toBe(2);
		} finally {
			if (prior === undefined) delete process.env.SHIELD360_SECURITY_PRICING_CUTOFF;
			else process.env.SHIELD360_SECURITY_PRICING_CUTOFF = prior;
		}
	});
});

describe("grandfathered legacy plans", () => {
	it("still resolve to what they were sold: the legacy catalog, its allowances and modules", () => {
		const snapshot = snapshotOf(record({ plan: "team", base316PlanKey: "saas_team_monthly", base316SubscriptionCreatedAt: new Date("2026-11-10T00:00:00Z") }));
		expect(snapshot.saasCatalog).toBe("legacy");
		expect(snapshot.saasTier).toBe("team");
		expect(snapshot.limits.devices).toBe(SAAS_ALLOWANCES.team.computers);
		expect(snapshot.limits.hosts).toBeNull();
		expect(snapshot.modules).toEqual(expect.arrayContaining(["developer", "observability"]));
		expect(base316KeyTerms("extra_bundle_all_monthly")).toMatchObject({ kind: "module" });
		expect(base316KeyTerms("extra_computers_annual")).toMatchObject({ kind: "quantity", addOn: "computers" });
	});

	it("lists the legacy plans and add-ons for archiving, never for creating", () => {
		expect(LEGACY_SAAS_PLAN_KEYS).toEqual(["saas_free", "saas_team_monthly", "saas_team_annual", "saas_business_monthly", "saas_business_annual"]);
		expect(LEGACY_FOUR_PILLAR_ADD_ON_KEYS).toEqual(expect.arrayContaining(["extra_computers_monthly", "extra_bundle_all_annual", "extra_engineering_monthly"]));
		const created = securityAddons().map((a) => a.key);
		expect(created.some((key) => LEGACY_FOUR_PILLAR_ADD_ON_KEYS.includes(key))).toBe(false);
	});
});

describe("plugins and the bundle", () => {
	it("prices Engineering $49, Finance $49, Compliance & Risk $199, all three $237.60 (exactly 20% off $297)", () => {
		expect(SAAS_MODULE_ADD_ONS.plugin_engineering.monthly).toBe(49);
		expect(SAAS_MODULE_ADD_ONS.plugin_finance.monthly).toBe(49);
		expect(SAAS_MODULE_ADD_ONS.plugin_compliance_risk.monthly).toBe(199);
		expect(PLUGIN_BUNDLE_MONTHLY).toBe(237.6);
		const bundle = securityAddons().find((a) => a.key === "extra_plugin_bundle_annual")!;
		expect(bundle.amount).toBe("2376");
	});

	it("sells plugins on every security plan, Free included", () => {
		const engineering = securityAddons().find((a) => a.key === "extra_plugin_engineering_monthly")!;
		expect(engineering.planKeys).toEqual(["security_free", "security_team_monthly", "security_business_monthly"]);
		expect(isPluginKey("extra_plugin_finance_annual")).toBe(true);
		expect(isPluginKey("extra_sec_apps_monthly")).toBe(false);
		expect(saasModuleAddOnOf("extra_plugin_bundle_monthly")?.addOn).toBe("plugin_bundle");
	});

	it("never holds the bundle together with a single plugin", () => {
		expect(bundleConflicts("plugin_bundle", ["plugin_finance", "plugin_engineering"])).toEqual(["plugin_finance", "plugin_engineering"]);
		expect(bundleConflicts("plugin_compliance_risk", ["plugin_bundle"])).toEqual(["plugin_bundle"]);
		expect(bundleConflicts("plugin_finance", ["plugin_engineering"])).toEqual([]);
		// The legacy rule still stands.
		expect(bundleConflicts("bundle_all", ["security"])).toEqual(["security"]);
	});
});

describe("red team", () => {
	it("is Business and up on the security plans, never refused on a legacy plan", () => {
		expect(planIncludes("team", "red_team", "business", "security")).toBe(true);
		expect(planIncludes("team", "red_team", "team", "security")).toBe(false);
		expect(planIncludes("personal", "red_team", "free", "security")).toBe(false);
		expect(planIncludes("personal", "red_team", null, "security")).toBe(false);
		expect(planIncludes("enterprise", "red_team", null, "security")).toBe(true);
		expect(planIncludes("team", "red_team", "team", "legacy")).toBeNull();
	});

	it("includes the agent gateway on the security Free", () => {
		expect(planIncludes("personal", "agent_gateway", null, "security")).toBe(true);
		expect(planIncludes("personal", "agent_gateway", null, "legacy")).toBe(false);
	});
});

describe("metered versions and the annual allowance", () => {
	const featureIds = new Proxy({} as Record<string, string>, { get: (_t, key) => `f_${String(key)}` });

	it("prices every covered type and the Engineering usage above the included amounts, propagation AUTO", () => {
		expect(SECURITY_VERSION_PLAN_KEYS).toEqual(["security_team_monthly", "security_business_monthly", "security_team_annual", "security_business_annual"]);
		const body = securityVersionBody("security_team_monthly", featureIds, "pv_free");
		expect(body.propagation).toBe("AUTO");
		const priced = Object.fromEntries(body.prices.filter((p: any) => p.featureId).map((p: any) => [p.featureId, p.amount]));
		expect(priced).toMatchObject({ f_computers_metered: "5.00", f_hosts_metered: "9.00", f_mailboxes_metered: "2.00", f_edge_instances_metered: "99.00", f_ai_agents_metered: "4.00", f_protected_apps_metered: "19.00", f_spans_metered: "0.0000005" });
		const limit = (b: any, key: string) => b.entitlements.find((e: any) => e.featureId === key).limit;
		expect(limit(body, "f_hosts_metered")).toBe(5);
		expect(limit(body, "f_spans_metered")).toBe(1_000_000);
	});

	it("makes the annual allowance the monthly × 12 for usage, keeps counts monthly at a year's price per unit", () => {
		const body = securityVersionBody("security_business_annual", featureIds, "pv_free");
		const limit = (key: string) => body.entitlements.find((e: any) => e.featureId === key) as any;
		expect(limit("f_spans_metered").limit).toBe(10_000_000 * 12);
		expect(limit("f_spans_metered").resetInterval).toBe("YEAR");
		expect(limit("f_computers_metered").limit).toBe(100);
		const priced = Object.fromEntries(body.prices.filter((p: any) => p.featureId).map((p: any) => [p.featureId, p.amount]));
		expect(priced.f_computers_metered).toBe("50");
		expect(priced.f_spans_metered).toBe("0.0000005");
		expect(() => securityVersionBody("security_free", featureIds, "pv_free")).toThrow();
	});
});

describe("standalone products", () => {
	it("sells Edge Firewall $99 and Email Security $2 per unit, and Edge by the hour on marketplaces", () => {
		const plans = standalonePlans();
		expect(plans.map((p) => [p.key, (p.prices[0] as any).amount])).toEqual([
			["edge_firewall_monthly", "99"],
			["edge_firewall_annual", "990"],
			["email_security_monthly", "2"],
			["email_security_annual", "20"],
		]);
		expect(standaloneOf(EDGE_MARKETPLACE_PLAN_KEY)).toEqual({ product: "edge_firewall", interval: "monthly" });
		expect(marketplacePlan().prices).toEqual([]);
		const version = marketplaceVersionBody(new Proxy({} as Record<string, string>, { get: (_t, key) => `f_${String(key)}` }));
		expect(version.prices).toEqual([{ model: "PER_UNIT", featureId: "f_edge_instance_hours_metered", amount: "0.15" }]);
	});

	it("covers only the product's own unit, the subscription quantity", () => {
		const limits = limitsFor({ plan: "team", seats: 4, standalone: "email_security", saasCatalog: "security" });
		expect([limits.mailboxes, limits.devices, limits.hosts, limits.edgeInstances, limits.aiAgents, limits.productionApps]).toEqual([4, 0, 0, 0, 0, 0]);
		const edge = limitsFor({ plan: "team", seats: 2, standalone: "edge_firewall", saasCatalog: "security" });
		expect(edge.edgeInstances).toBe(2);
		expect(edge.productionApps).toBeNull();
	});
});

describe("metering in both modes", () => {
	it("reports the covered types on a security plan, and Engineering usage only with the plugin", () => {
		expect(metersToReport({ saasCatalog: "security", modules: ["security"] })).toEqual(["protectedApps", "computers", "hosts", "mailboxes", "edgeInstances", "aiAgents"]);
		expect(metersToReport({ saasCatalog: "security", modules: ["security", "observability", "developer"] })).toEqual(expect.arrayContaining(["spans", "logGb", "metricSamples", "aiAgents"]));
		expect(metersToReport({ saasCatalog: "legacy", modules: [] })).toEqual(["spans", "logGb", "metricSamples", "protectedApps", "computers"]);
		expect(billedForUsage({ saasTier: "business", status: "active" })).toBe(true);
		expect(billedForUsage({ saasTier: "free", status: "active" })).toBe(false);
		expect(billedForUsage({ saasTier: "team", status: "trialing" })).toBe(false);
	});

	it("never reports from a self-hosted deployment", async () => {
		const record = jest.fn();
		expect(await reportPillarUsageToBase316({ enabled: () => false, record })).toBeNull();
		expect(record).not.toHaveBeenCalled();
	});

	it("counts a host agent as a server, Edge and proxies as neither, everything else as a computer", () => {
		expect(resourceForDeviceKind("host")).toBe("hosts");
		expect(resourceForDeviceKind("edge")).toBeNull();
		expect(resourceForDeviceKind("proxy")).toBeNull();
		expect(resourceForDeviceKind("browser")).toBe("devices");
		expect(resourceForDeviceKind(undefined)).toBe("devices");
	});
});

describe("the usage view on a security plan", () => {
	const meters = (over: Partial<Record<string, { used: number; included: number | null; projected: number | null }>> = {}) => ({
		protectedApps: { used: 2, included: 3, projected: 2 },
		computers: { used: 30, included: 25, projected: 30 },
		hosts: { used: 1, included: 5, projected: 1 },
		mailboxes: { used: 0, included: 25, projected: 0 },
		edgeInstances: { used: 1, included: 1, projected: 1 },
		aiAgents: { used: 4, included: 10, projected: 4 },
		spans: { used: 2_000_000, included: 1_000_000, projected: 2_000_000 },
		logGb: { used: 1, included: 10, projected: 1 },
		metricSamples: { used: 0, included: 100_000_000, projected: null },
		...over,
	});

	it("bills covered types past the allowance at the security price and says so", () => {
		const view = buildPillarUsageView({ month: "2026-11", tier: "team", free: false, modules: ["security"], meters: meters(), catalog: "security" });
		if (view.mode !== "saas") throw new Error("saas");
		const security = view.pillars.find((p) => p.id === "security")!;
		expect(security.held).toBe(true);
		expect(security.meters.map((m) => m.id)).toEqual(["protectedApps", "computers", "hosts", "mailboxes", "edgeInstances", "aiAgents"]);
		expect(security.meters.find((m) => m.id === "computers")!.overageUsd).toBe(25);
		expect(view.banners).toContain("covered_over");
		// No Engineering plugin: its usage is not billed.
		expect(view.pillars.find((p) => p.id === "engineering")!.overageUsd).toBe(0);
		expect(view.totalOverageUsd).toBe(25);
	});

	it("bills Engineering usage with the plugin", () => {
		const view = buildPillarUsageView({ month: "2026-11", tier: "team", free: false, modules: ["security", "observability", "developer"], meters: meters(), catalog: "security" });
		if (view.mode !== "saas") throw new Error("saas");
		expect(view.pillars.find((p) => p.id === "engineering")!.overageUsd).toBe(0.5);
	});

	it("on Free, a reached covered type is a cap, not an overage", () => {
		const view = buildPillarUsageView({
			month: "2026-11",
			tier: "free",
			free: true,
			modules: ["security"],
			meters: meters({ computers: { used: 3, included: 3, projected: 3 }, edgeInstances: { used: 2, included: null, projected: 2 } }),
			catalog: "security",
		});
		if (view.mode !== "saas") throw new Error("saas");
		expect(view.banners).toContain("free_cap_reached");
		expect(view.totalOverageUsd).toBe(0);
	});
});
