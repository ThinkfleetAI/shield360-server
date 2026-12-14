/**
 * @jest-environment node
 *
 * SHIELD: four-pillar billing — the pure parts: the add-on keys (new and
 * old), what the tiers grant, the bundle rule, the Free plan cap at the ingest
 * entrance (drops past the allowance and counts it; no cap never drops), the
 * per-pillar view and its estimates, and the catalogue's metered versions.
 */
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/organisation", () => ({ getCurrentOrganisation: jest.fn() }));

import { applyControls, compileControls, logBytes } from "@/lib/ingest-controls/engine";
import {
	SAAS_MODULE_ADD_ONS,
	SAAS_PILLAR_ADD_ON_ORDER,
	SAAS_TIER_MODULES,
	addOnModulesFromEntitlements,
	allowancesFromEntitlements,
	base316KeyTerms,
	bundleConflicts,
	limitsFor,
	saasModuleAddOnOf,
	saasPillarCutoff,
	saasTierModules,
	modulesForSubscription,
	type Base316FeatureEvaluation,
	SAAS_METERS,
	SAAS_METER_ORDER,
	abuseCeiling,
	ceilingOverridesFrom,
	readStoredMetered,
} from "@/lib/base316/plans";
import { ceilingLevels } from "@/lib/base316/plan-caps";
import { isPrepaidBlock, prepaidRefusal } from "@/lib/base316/addon-route";
import { LEGACY_MODULE_ADD_ON_KEYS, SAAS_PILLAR_VERSION_PLAN_KEYS, propagationOutcome, propagationSafety, saasFeatures, saasMeters, saasPillarVersionBody, versionHasMeteredPrices } from "@/lib/base316/catalogue";
import { buildPillarUsageView, heldPillars, meterView } from "@/lib/billing/pillars";
import { billedForUsage, countBeyondAddOns, previousUtcDay } from "@/lib/billing/usage-recorder";
import { freeCapLevels, freeCapLimits, isFreePlan } from "@/lib/base316/plan-caps";
import { protectedEdgeRoutes } from "@/lib/billing/protected-apps";
import { MODULE_IDS } from "@/lib/modules/catalog";
import { WORKSPACES } from "@/lib/workspaces/catalog";

const sorted = (list: readonly string[]) => [...list].sort();

describe("add-on keys", () => {
	it("reads the four pillars and the bundle, monthly and annual", () => {
		expect(saasModuleAddOnOf("extra_engineering_monthly")).toEqual({ addOn: "engineering", interval: "monthly" });
		expect(saasModuleAddOnOf("EXTRA_COMPLIANCE_RISK_ANNUAL")).toEqual({ addOn: "compliance_risk", interval: "annual" });
		expect(saasModuleAddOnOf("extra_bundle_all_monthly")).toEqual({ addOn: "bundle_all", interval: "monthly" });
		expect(saasModuleAddOnOf("extra_security_monthly")).toEqual({ addOn: "security", interval: "monthly" });
		expect(saasModuleAddOnOf("extra_cost_annual")).toEqual({ addOn: "cost", interval: "annual" });
		expect(saasModuleAddOnOf("extra_bundle_monthly")).toBeNull();
		expect(SAAS_PILLAR_ADD_ON_ORDER).toEqual(["engineering", "security", "cost", "compliance_risk", "bundle_all"]);
	});

	it("each pillar grants its workspace's modules", () => {
		expect(sorted(SAAS_MODULE_ADD_ONS.engineering.modules)).toEqual(sorted(WORKSPACES.engineering.modules));
		// The billing security add-on grants the security module; the workspace now holds both security and compliance.
		expect(SAAS_MODULE_ADD_ONS.security.modules).toEqual(["security"]);
		expect(SAAS_MODULE_ADD_ONS.cost.modules).toEqual(WORKSPACES.finance.modules);
		expect(SAAS_MODULE_ADD_ONS.compliance_risk.modules).toEqual(["compliance"]);
	});

	it("the bundle grants all three workspaces", () => {
		expect(sorted(SAAS_MODULE_ADD_ONS.bundle_all.modules)).toEqual(sorted(MODULE_IDS));
		for (const id of ["engineering", "security", "finance"] as const) {
			expect(WORKSPACES[id].modules.every((m) => SAAS_MODULE_ADD_ONS.bundle_all.modules.includes(m))).toBe(true);
		}
		expect(base316KeyTerms("extra_bundle_all_annual")).toMatchObject({ kind: "module", addOn: "bundle_all" });
	});

	it("keeps the old keys granting what they did, Compliance & Risk's module included", () => {
		expect(base316KeyTerms("extra_compliance_monthly")).toMatchObject({ kind: "module", modules: ["compliance"] });
		expect(sorted(SAAS_MODULE_ADD_ONS.governance.modules)).toEqual(["compliance", "finance", "security"]);
		for (const old of ["compliance", "governance"] as const) {
			expect(SAAS_MODULE_ADD_ONS[old].modules).toContain("compliance");
		}
		expect(base316KeyTerms("extra_cost_monthly")).toMatchObject({ kind: "module", modules: ["finance"] });
		expect(LEGACY_MODULE_ADD_ON_KEYS).toEqual(["extra_compliance_monthly", "extra_compliance_annual", "extra_governance_monthly", "extra_governance_annual"]);
	});

	it("grants an add-on's modules from Base316's entitlements, old and new alike", () => {
		const row = (featureKey: string): Base316FeatureEvaluation => ({ featureKey, allowed: true, reason: null, limit: null, source: { addons: { granted: true } } });
		const bundle = SAAS_MODULE_ADD_ONS.bundle_all.modules.map((m) => row(`module_${m}`));
		expect(sorted(addOnModulesFromEntitlements(bundle))).toEqual(sorted(MODULE_IDS));
		const governance = addOnModulesFromEntitlements(["finance", "compliance", "security"].map((m) => row(`module_${m}`)));
		const held = modulesForSubscription({ effectivePlan: "team", plan: "team", planKey: "saas_team_monthly", addOns: [], addOnModules: governance, subscribedAt: new Date("2026-12-01") });
		expect(held.modules).toEqual(expect.arrayContaining(["compliance", "finance", "security"]));
	});
});

describe("the bundle and a single pillar", () => {
	it("refuses the bundle beside a pillar, and a pillar beside the bundle, naming what is in the way", () => {
		expect(bundleConflicts("bundle_all", ["security", "cost"])).toEqual(["security", "cost"]);
		expect(bundleConflicts("engineering", ["bundle_all"])).toEqual(["bundle_all"]);
		expect(bundleConflicts("engineering", ["security"])).toEqual([]);
		expect(bundleConflicts("bundle_all", [])).toEqual([]);
		// The legacy add-ons are not pillars on sale.
		expect(bundleConflicts("bundle_all", ["governance"])).toEqual([]);
	});
});

describe("what the tiers grant", () => {
	const after = new Date("2027-03-01T00:00:00Z");
	const before = new Date("2026-12-01T00:00:00Z");

	it("is unchanged until the owner sets the pillar cutoff", () => {
		expect(saasPillarCutoff({})).toBeNull();
		expect(saasTierModules("team", after, {})).toEqual(SAAS_TIER_MODULES.team);
		expect(saasPillarCutoff({ SHIELD360_SAAS_PILLAR_CUTOFF: "nonsense" })).toBeNull();
	});

	it("after the cutoff: Team and Business are the platform, Free keeps Engineering; older subscriptions keep theirs", () => {
		const env = { SHIELD360_SAAS_PILLAR_CUTOFF: "2027-01-01" };
		expect(saasTierModules("team", after, env)).toEqual([]);
		expect(saasTierModules("business", after, env)).toEqual([]);
		expect(sorted(saasTierModules("free", after, env))).toEqual(["developer", "observability"]);
		expect(saasTierModules("team", before, env)).toEqual(SAAS_TIER_MODULES.team);
		// An unknown date is an existing customer.
		expect(saasTierModules("team", null, env)).toEqual(saasTierModules("team", null, {}));
	});
});

describe("allowances", () => {
	it("adds included metric samples: Free 10M, Team 100M, Business 1B", () => {
		expect(limitsFor({ plan: "personal", saasTier: "free" }).metricSamplesPerMonth).toBe(10_000_000);
		expect(limitsFor({ plan: "team", saasTier: "team" }).metricSamplesPerMonth).toBe(100_000_000);
		expect(limitsFor({ plan: "team", saasTier: "business" }).metricSamplesPerMonth).toBe(1_000_000_000);
	});

	it("caps only Free, in records for spans and metrics and bytes for logs", () => {
		const free = { effectivePlan: "personal", limits: limitsFor({ plan: "personal", saasTier: "free" }) } as never;
		expect(isFreePlan(free)).toBe(true);
		expect(freeCapLimits(free)).toEqual({ spans: 100_000, logs: 1e9, metrics: 10_000_000 });
		const team = { effectivePlan: "team", limits: limitsFor({ plan: "team", saasTier: "team" }) } as never;
		expect(freeCapLimits(team)).toBeNull();
		expect(freeCapLimits(null)).toBeNull();
	});

	it("alerts at 80% and 100%, and at 100% once anything was dropped", () => {
		expect(freeCapLevels(79, 100, false)).toEqual([]);
		expect(freeCapLevels(80, 100, false)).toEqual([80]);
		expect(freeCapLevels(100, 100, false)).toEqual([80, 100]);
		expect(freeCapLevels(10, 100, true)).toEqual([80, 100]);
	});
});

describe("the Free plan cap at the ingest entrance", () => {
	const kv = (key: string, value: string) => ({ key, value: { stringValue: value } });
	const spans = (n: number, error = false) => ({
		resourceSpans: [
			{
				resource: { attributes: [kv("service.name", "checkout")] },
				scopeSpans: [{ spans: Array.from({ length: n }, (_, i) => ({ traceId: `t${i}`, spanId: `s${i}`, ...(error ? { status: { code: 2 } } : {}) })) }],
			},
		],
	});
	const none = compileControls([], []);

	it("drops what is past the month's allowance and counts it as capped, errors included", () => {
		const request = spans(10, true) as Record<string, unknown>;
		const outcome = applyControls(none, "traces", request, () => 0, { limit: 100, unit: "records", used: 96 });
		const u = outcome.usage.get("checkout")!;
		expect(u).toMatchObject({ received: 10, kept: 4, capped: 6 });
		expect(outcome.planKept).toBe(4);
		expect(outcome.planCapped).toBe(6);
		expect((request as any).resourceSpans[0].scopeSpans[0].spans).toHaveLength(4);
	});

	it("measures logs in bytes", () => {
		const record = { body: { stringValue: "x".repeat(100) }, attributes: [] };
		const size = logBytes(record);
		const request = { resourceLogs: [{ resource: { attributes: [kv("service.name", "api")] }, scopeLogs: [{ logRecords: [record, { ...record }, { ...record }] }] }] };
		const outcome = applyControls(none, "logs", request, () => 0, { limit: size * 2, unit: "bytes", used: 0 });
		expect(outcome.usage.get("api")).toMatchObject({ kept: 2, capped: 1, bytes: size * 2 });
	});

	it("never drops for the plan when there is no plan cap (a paid plan, self-hosted)", () => {
		const request = spans(1000) as Record<string, unknown>;
		const outcome = applyControls(none, "traces", request, () => 0, null);
		expect(outcome.usage.get("checkout")).toMatchObject({ received: 1000, kept: 1000, capped: 0 });
		expect(outcome.planCapped).toBe(0);
	});

	it("runs after the environment's own cap: what that cap drops is not counted against the plan", () => {
		const cap = { id: "cap1", signal: "spans" as const, service: "", dailyLimit: 3, keepPercent: 100, overflowKeepPercent: 0, keepErrors: false, enabled: true };
		const outcome = applyControls(compileControls([cap], []), "traces", spans(10) as Record<string, unknown>, () => 0, { limit: 2, unit: "records", used: 0 });
		expect(outcome.usage.get("checkout")).toMatchObject({ kept: 2, capped: 8 });
		expect(outcome.capKept.get("cap1")).toBe(2);
		expect(outcome.planKept).toBe(2);
	});
});

describe("Settings → Billing per pillar", () => {
	const meters = {
		spans: { used: 2_000_000, included: 1_000_000, projected: 4_000_000 },
		logGb: { used: 5, included: 10, projected: 9 },
		metricSamples: { used: 10_000_000, included: 100_000_000, projected: 30_000_000 },
		protectedApps: { used: 5, included: 3, projected: 5 },
		computers: { used: 4, included: 5, projected: 4 },
	};

	it("projects a paid plan's overage in dollars: spans $0.50 per 1M, protected apps $19", () => {
		const view = buildPillarUsageView({ month: "2026-11", tier: "team", free: false, modules: ["developer", "observability", "security"], meters });
		if (view.mode !== "saas") throw new Error("saas");
		const engineering = view.pillars.find((p) => p.id === "engineering")!;
		expect(engineering.held).toBe(true);
		expect(engineering.meters.find((m) => m.id === "spans")).toMatchObject({ overageUnits: 3_000_000, overageUsd: 1.5, state: "over" });
		expect(view.pillars.find((p) => p.id === "security")!.overageUsd).toBe(38);
		expect(view.pillars.find((p) => p.id === "finance")).toMatchObject({ held: false, meters: [] });
		expect(view.totalOverageUsd).toBe(39.5);
		expect(view.banners).toEqual(["protected_apps_over"]);
		expect(view.estimated).toBe(true);
	});

	it("Free has no overage, only a cap, and warns at 80%", () => {
		const view = buildPillarUsageView({
			month: "2026-11",
			tier: "free",
			free: true,
			modules: ["developer", "observability"],
			meters: { ...meters, spans: { used: 85_000, included: 100_000, projected: 200_000 } },
		});
		if (view.mode !== "saas") throw new Error("saas");
		expect(view.totalOverageUsd).toBe(0);
		expect(view.banners).toEqual(["free_cap_warning"]);
		expect(meterView("spans", { used: 100_000, included: 100_000, projected: null }, true).state).toBe("reached");
	});

	it("shows computers over the included count as billed, never stopped", () => {
		expect(meterView("computers", { used: 8, included: 5, projected: null }, false)).toMatchObject({ overageUnits: 3, overageUsd: 21, state: "over" });
		expect(meterView("logGb", { used: 12, included: 10, projected: 20 }, false)).toMatchObject({ overageUnits: 10, overageUsd: 4 });
		expect(meterView("metricSamples", { used: 1, included: null, projected: 5 }, false)).toMatchObject({ overageUnits: 0, state: "ok" });
	});

	it("annual: the year to date against the year's allowance, the month beside it, a year's price per extra app, and a warning before the year-end bill", () => {
		const view = buildPillarUsageView({
			month: "2026-11",
			tier: "team",
			free: false,
			interval: "annual",
			periodStart: "2026-03-01",
			periodEnd: "2027-03-01",
			modules: ["developer", "observability", "security"],
			meters: {
				...meters,
				spans: { used: 10_000_000, included: 12_000_000, projected: 14_000_000, monthToDate: 900_000 },
				protectedApps: { used: 4, included: 3, projected: 4 },
			},
		});
		if (view.mode !== "saas") throw new Error("saas");
		expect(view).toMatchObject({ interval: "annual", periodStart: "2026-03-01", periodEnd: "2027-03-01" });
		const spans = view.pillars[0].meters.find((m) => m.id === "spans")!;
		expect(spans).toMatchObject({ monthToDate: 900_000, overageUnits: 2_000_000, overageUsd: 1, state: "warning" });
		expect(view.pillars.find((p) => p.id === "security")!.overageUsd).toBe(190);
		expect(view.banners).toEqual(expect.arrayContaining(["annual_allowance_warning", "protected_apps_over"]));
		const monthly = buildPillarUsageView({ month: "2026-11", tier: "team", free: false, modules: [], meters });
		expect(monthly.mode === "saas" && monthly.interval).toBe("monthly");
		expect(monthly.mode === "saas" && monthly.banners.some((b) => b.startsWith("annual"))).toBe(false);
	});

	it("knows which pillars are held from the modules", () => {
		expect(Array.from(heldPillars(["compliance"]))).toEqual(["compliance_risk"]);
		expect(Array.from(heldPillars(MODULE_IDS))).toEqual(["engineering", "security", "finance", "compliance_risk"]);
	});
});

describe("metering helpers", () => {
	it("reports the previous UTC day", () => {
		expect(previousUtcDay(new Date("2026-11-18T02:00:00Z"))).toBe("2026-11-17");
		expect(previousUtcDay(new Date("2026-12-01T00:30:00Z"))).toBe("2026-11-30");
	});

	it("bills only a live paid tier, active or past due", () => {
		expect(billedForUsage({ saasTier: "team", status: "active" })).toBe(true);
		expect(billedForUsage({ saasTier: "business", status: "past_due" })).toBe(true);
		expect(billedForUsage({ saasTier: "team", status: "trialing" })).toBe(false);
		expect(billedForUsage({ saasTier: "free", status: "active" })).toBe(false);
		expect(billedForUsage({ saasTier: null, status: "active" })).toBe(false);
	});

	it("never bills the units an add-on already pays for", () => {
		// Team includes 3 apps; one extra_apps unit makes the allowance 4: 6 protected apps report 5 (the meter's limit is 3).
		expect(countBeyondAddOns(6, 4, 3)).toBe(5);
		expect(countBeyondAddOns(2, 4, 3)).toBe(1);
		expect(countBeyondAddOns(0, 4, 3)).toBe(0);
		expect(countBeyondAddOns(7, null, 3)).toBe(7);
	});

	it("counts Edge routes for apps, not routes that only proxy an AI vendor", () => {
		expect(protectedEdgeRoutes([{ name: "shop" }, { name: "openai", ai: true }, { name: "assistant", ai: true, aiApp: "observe" }])).toEqual(["shop", "assistant"]);
	});
});

describe("the catalogue's metered versions", () => {
	const featureIds = Object.fromEntries(saasFeatures().map((f) => [f.key, `feat_${f.key}`]));

	it("creates SUM meters for the data and MAX meters for the counts, with METERED features on them", () => {
		// SHIELD: security-first pricing — every meter, the covered types' MAX meters included.
		expect(saasMeters().map((m) => `${m.key}:${m.aggregation}:${m.eventName}`)).toEqual([
			"shield360_protected_apps:MAX:shield360.protected_apps",
			"shield360_computers:MAX:shield360.computers",
			"shield360_hosts:MAX:shield360.hosts",
			"shield360_mailboxes:MAX:shield360.mailboxes",
			"shield360_edge_instances:MAX:shield360.edge_instances",
			"shield360_ai_agents:MAX:shield360.ai_agents",
			"shield360_spans:SUM:shield360.telemetry_spans",
			"shield360_log_gb:SUM:shield360.log_gb",
			"shield360_metric_samples:SUM:shield360.metric_samples",
		]);
		const metered = saasFeatures().filter((f) => f.type === "METERED");
		expect(metered.map((f) => f.key)).toEqual([
			"protected_apps_metered",
			"computers_metered",
			"hosts_metered",
			"mailboxes_metered",
			"edge_instances_metered",
			"ai_agents_metered",
			"spans_metered",
			"logs_gb",
			"metric_samples",
		]);
		expect(saasFeatures().filter((f) => f.key === "metric_samples")).toHaveLength(1);
	});

	it("publishes monthly Team and Business versions with per-unit prices above the included amounts, propagation AUTO", () => {
		expect(SAAS_PILLAR_VERSION_PLAN_KEYS).toEqual(["saas_team_monthly", "saas_team_annual", "saas_business_monthly", "saas_business_annual"]);
		const body = saasPillarVersionBody("saas_team_monthly", featureIds, "pv_free");
		expect(body.propagation).toBe("AUTO");
		expect(body.prices).toEqual(
			expect.arrayContaining([
				{ model: "FLAT", amount: "49" },
				{ model: "PER_UNIT", featureId: "feat_spans_metered", amount: "0.0000005" },
				{ model: "PER_UNIT", featureId: "feat_logs_gb", amount: "0.40" },
				{ model: "PER_UNIT", featureId: "feat_metric_samples", amount: "0.0000001" },
				{ model: "PER_UNIT", featureId: "feat_protected_apps_metered", amount: "19.00" },
				{ model: "PER_UNIT", featureId: "feat_computers_metered", amount: "7.00" },
			])
		);
		expect(body.entitlements).toEqual(
			expect.arrayContaining([
				{ featureId: "feat_spans_metered", limit: 1_000_000, resetInterval: "MONTH" },
				{ featureId: "feat_protected_apps_metered", limit: 3, resetInterval: "MONTH" },
				{ featureId: "feat_metric_samples", limit: 100_000_000, resetInterval: "MONTH" },
			])
		);
		expect(body.entitlements.filter((e) => e.featureId === "feat_metric_samples")).toHaveLength(1);
		expect(() => saasPillarVersionBody("saas_free", featureIds, "pv_free")).toThrow();
	});

	// OWNER 2026-11-18: annual plans are metered too, billed at the year's end.
	it("publishes annual versions: the year's allowance is the month × 12 at the same rates; counted units stay monthly at a year's price", () => {
		const body = saasPillarVersionBody("saas_business_annual", featureIds, "pv_free");
		expect(body.propagation).toBe("AUTO");
		expect(body.prices).toEqual(
			expect.arrayContaining([
				{ model: "FLAT", amount: "2990" },
				{ model: "PER_UNIT", featureId: "feat_spans_metered", amount: "0.0000005" },
				{ model: "PER_UNIT", featureId: "feat_logs_gb", amount: "0.40" },
				{ model: "PER_UNIT", featureId: "feat_metric_samples", amount: "0.0000001" },
				{ model: "PER_UNIT", featureId: "feat_protected_apps_metered", amount: "190" },
				{ model: "PER_UNIT", featureId: "feat_computers_metered", amount: "70" },
			])
		);
		expect(body.entitlements).toEqual(
			expect.arrayContaining([
				{ featureId: "feat_spans_metered", limit: 120_000_000, resetInterval: "YEAR" },
				{ featureId: "feat_logs_gb", limit: 1_200, resetInterval: "YEAR" },
				{ featureId: "feat_metric_samples", limit: 12_000_000_000, resetInterval: "YEAR" },
				{ featureId: "feat_protected_apps_metered", limit: 10, resetInterval: "YEAR" },
				{ featureId: "feat_computers_metered", limit: 25, resetInterval: "YEAR" },
			])
		);
	});

	it("reads an annual version's metric samples back as a month's allowance", () => {
		const row = (featureKey: string, limit: number): Base316FeatureEvaluation => ({ featureKey, allowed: true, reason: null, limit });
		expect(allowancesFromEntitlements("team", [row("metric_samples", 1_200_000_000)], "annual").metricSamplesPerMonth).toBe(100_000_000);
		expect(allowancesFromEntitlements("team", [row("metric_samples", 100_000_000)], "monthly").metricSamplesPerMonth).toBe(100_000_000);
		// Spans' allowance is the QUANTITY telemetry_spans feature, a month's on either version.
		expect(allowancesFromEntitlements("team", [row("telemetry_spans", 1_000_000)], "annual").telemetrySpansPerMonth).toBe(1_000_000);
	});

	it("knows a version that already prices every meter", () => {
		const prices = saasPillarVersionBody("saas_business_monthly", featureIds, "pv").prices;
		expect(versionHasMeteredPrices({ prices }, featureIds)).toBe(true);
		expect(versionHasMeteredPrices({ prices: [{ featureId: null }] }, featureIds)).toBe(false);
		expect(versionHasMeteredPrices(null, featureIds)).toBe(false);
	});
});

// SHIELD: four-pillar billing — owner decisions of 2026-11-18 (prepaid blocks, managed ClickHouse only, abuse ceiling, propagation).
describe("owner decisions", () => {
	const featureIds = Object.fromEntries(saasFeatures().map((f) => [f.key, `feat_${f.key}`]));

	it("has no bring-your-own-ClickHouse meters, features or prices: SaaS telemetry lives in Shield360-managed ClickHouse", () => {
		expect(SAAS_METER_ORDER).toEqual(["spans", "logGb", "metricSamples", "protectedApps", "computers"]);
		expect(Object.keys(SAAS_METERS).some((id) => /byo/i.test(id))).toBe(false);
		expect(saasMeters().some((m) => /byo/i.test(`${m.key} ${m.eventName}`))).toBe(false);
		expect(saasFeatures().some((f) => /byo|your own ClickHouse/i.test(`${f.key} ${f.name} ${f.description}`))).toBe(false);
		for (const key of ["saas_team_monthly", "saas_business_annual"]) {
			const body = saasPillarVersionBody(key, featureIds, "pv");
			expect(JSON.stringify(body)).not.toMatch(/byo/i);
			expect(body.entitlements).toEqual(expect.arrayContaining([{ featureId: "feat_spans_metered", limit: expect.any(Number), resetInterval: key.endsWith("annual") ? "YEAR" : "MONTH" }]));
		}
	});

	it("shows only the standard meters on the Engineering pillar", () => {
		const meters = {
			spans: { used: 1, included: 1_000_000, projected: 1 },
			logGb: { used: 0, included: 10, projected: 0 },
			metricSamples: { used: 0, included: 100_000_000, projected: 0 },
			protectedApps: { used: 0, included: 3, projected: 0 },
			computers: { used: 0, included: 5, projected: 0 },
		};
		const view = buildPillarUsageView({ month: "2026-11", tier: "team", free: false, modules: ["developer"], meters });
		if (view.mode !== "saas") throw new Error("saas");
		expect(view.pillars[0].meters.map((m) => m.id)).toEqual(["spans", "logGb", "metricSamples"]);
	});

	it("counts what the abuse ceiling drops as capped_ceiling, apart from the Free cap", () => {
		const request = { resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] }, scopeSpans: [{ spans: [{ traceId: "a" }, { traceId: "b" }, { traceId: "c" }] }] }] };
		const outcome = applyControls(compileControls([], []), "traces", request, () => 0, { limit: 10, unit: "records", used: 9, kind: "ceiling" });
		expect(outcome.usage.get("api")).toMatchObject({ kept: 1, capped: 0, cappedCeiling: 2 });
	});

	it("sets the ceiling per tier (10× included) unless the record sets its own", () => {
		expect(abuseCeiling("spans", 1_000_000, "team", {})).toBe(10_000_000);
		expect(abuseCeiling("logs", null, "team", {})).toBeNull();
		expect(abuseCeiling("spans", 1_000_000, "business", { spans: 3 })).toBe(3);
		expect(abuseCeiling("metrics", 1, "team", { metrics: null })).toBeNull();
		expect(ceilingOverridesFrom({ ingestCeilings: { spans: 5, logs: "x", metrics: null } })).toEqual({ spans: 5, metrics: null });
		expect(ceilingOverridesFrom(null)).toEqual({});
		expect(ceilingLevels(6_000_000, 1_000_000, 10_000_000, false).map((l) => `${l.what}${l.percent}`)).toEqual(["included80", "included100", "ceiling50"]);
		expect(ceilingLevels(1, 1_000_000, 10_000_000, true).map((l) => `${l.what}${l.percent}`)).toEqual(["ceiling50", "ceiling90", "ceiling100"]);
	});

	it("does not sell prepaid spans and logs blocks on a metered version", async () => {
		expect(isPrepaidBlock("extra_spans_monthly")).toBe(true);
		expect(isPrepaidBlock("extra_logs_annual")).toBe(true);
		expect(isPrepaidBlock("extra_apps_monthly")).toBe(false);
		const refused = prepaidRefusal({ metered: true }, "extra_spans_monthly");
		expect(refused?.status).toBe(409);
		expect(await refused!.json()).toMatchObject({ code: "prepaid_not_on_metered" });
		expect(prepaidRefusal({ metered: false }, "extra_spans_monthly")).toBeNull();
		expect(prepaidRefusal({ metered: true }, "extra_engineering_monthly")).toBeNull();
		expect(readStoredMetered({ meteredVersion: true })).toBe(true);
		expect(readStoredMetered({})).toBe(false);
	});

	it("refuses to publish a version unless subscribers certainly stay on theirs", () => {
		const body = saasPillarVersionBody("saas_team_monthly", featureIds, "pv");
		const published = { status: "PUBLISHED", version: 1, prices: [{ model: "FLAT", featureId: null, amount: "49" }] };
		expect(propagationSafety({ defaultPropagation: "GRANDFATHER", versions: [published] }, body)).toEqual({ ok: true });
		expect(propagationSafety({ defaultPropagation: "AUTO", versions: [published] }, body)).toEqual({ ok: true });
		// A Base316 that does not say its default (too old to take `propagation`): refused.
		expect(propagationSafety({ versions: [published] }, body).ok).toBe(false);
		expect(propagationSafety({ defaultPropagation: "MIGRATE_NOW", versions: [published] }, body).ok).toBe(false);
		expect(propagationSafety({ defaultPropagation: "GRANDFATHER", versions: [published] }, { ...body, propagation: "MIGRATE_NOW" }).ok).toBe(false);
		// The same price set would be lateral: AUTO would move everyone now.
		expect(propagationSafety({ defaultPropagation: "AUTO", versions: [{ ...published, prices: body.prices }] }, body).ok).toBe(false);
	});

	it("stops when Base316's answer moved or scheduled anyone, or did not say", () => {
		expect(propagationOutcome({ planVersionId: "pv", propagation: { ok: true, result: { policy: "GRANDFATHER", migrated: 0, scheduled: 0 } } })).toEqual({ ok: true, policy: "GRANDFATHER" });
		expect(propagationOutcome({ propagation: { ok: true, result: { policy: "MIGRATE_NOW", migrated: 3, scheduled: 0 } } }).ok).toBe(false);
		expect(propagationOutcome({ propagation: { ok: false, reason: "PREVIEW_REQUIRED" } }).ok).toBe(false);
		expect(propagationOutcome({ planVersionId: "pv" }).ok).toBe(false);
	});
});
