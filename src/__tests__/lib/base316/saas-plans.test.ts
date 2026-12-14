/**
 * @jest-environment node
 *
 * SHIELD: plans (SaaS base + add-ons, 2026-10-29) — base tiers set the
 * features, add-ons set the quantity. The keys cannot be read as any older
 * key; Base316's effective entitlements are the source of truth for the
 * amounts (Base316 adds the addons on the subscription), Draft A only the seed
 * and fallback; the add-ons are Base316 addons, not plans; and the catalogue
 * sync seeds them without changing anything that exists.
 */
import { execFileSync } from "child_process";
import path from "path";
import {
	SAAS_SSO_FEATURE_KEY,
	SUPERSEDED_ADD_ON_PLAN_KEYS,
	SUPERSEDED_SELF_SERVE_KEYS,
	saasAddonCreateBody,
	saasAddons,
	saasFeatures,
	saasPlanCreateBody,
	saasPlans,
} from "@/lib/base316/catalogue";
import {
	SAAS_ALLOWANCES,
	SAAS_TIER_MODULES,
	allowancesFromEntitlements,
	base316KeyTerms,
	isAddOnKey,
	limitsFor,
	modulesForSubscription,
	planForBase316Key,
	planIncludes,
	readStoredAllowances,
	saasAddOnOf,
	saasTierOf,
	selfServeTierOf,
} from "@/lib/base316/plans";
import { planAllowances } from "@/lib/usage/shared";

describe("keys", () => {
	it("reads the SaaS base tiers and add-ons", () => {
		expect(saasTierOf("saas_free")).toEqual({ tier: "free", interval: "monthly", catalog: "legacy" });
		expect(saasTierOf("SAAS_Team_Annual")).toEqual({ tier: "team", interval: "annual", catalog: "legacy" });
		expect(saasTierOf("saas_business_monthly")).toEqual({ tier: "business", interval: "monthly", catalog: "legacy" });
		expect(saasAddOnOf("extra_spans_annual")).toEqual({ addOn: "spans", interval: "annual" });
		for (const key of ["saas_team", "saas_free_monthly", "team_monthly", "free", "extra_apps", "extra_seats_monthly", "addon_apps_monthly"]) {
			expect(saasTierOf(key) ?? saasAddOnOf(key)).toBeNull();
		}
	});

	it("cannot be mis-read by the older parsers, and does not change how they read old keys", () => {
		for (const plan of saasPlans()) {
			expect(selfServeTierOf(plan.key)).toBeNull();
			expect(base316KeyTerms(plan.key).kind).toBe("plan");
		}
		for (const addon of saasAddons()) {
			expect(selfServeTierOf(addon.key)).toBeNull();
			// SHIELD: plans (SaaS module add-ons) — flat add-ons are module add-ons.
			expect(base316KeyTerms(addon.key).kind).toBe(addon.model === "FLAT" ? "module" : "quantity");
		}
		expect(base316KeyTerms("visibility_monthly")).toMatchObject({ kind: "plan", plan: "team", perComputer: true });
		expect(base316KeyTerms("team_finance_monthly")).toMatchObject({ kind: "plan", plan: "team", sku: "finance" });
		expect(base316KeyTerms("addon_security_annual")).toMatchObject({ kind: "addon", sku: "security" });
		expect(planForBase316Key("free")).toBe("personal");
	});

	it("maps the tiers to plans and modules, Business with single sign-on", () => {
		expect(planForBase316Key("saas_free")).toBe("personal");
		expect(planForBase316Key("saas_team_monthly")).toBe("team");
		expect(planForBase316Key("saas_business_annual")).toBe("team");
		expect(SAAS_TIER_MODULES.free).toContain("developer");
		expect(SAAS_TIER_MODULES.free).toContain("observability");
		// SHIELD: plans (SaaS module add-ons, 2026-11-03) — every tier is the
		// developer and observability tools; Cost, Security and Compliance are add-ons.
		for (const tier of ["free", "team", "business"] as const) {
			expect([...SAAS_TIER_MODULES[tier]].sort()).toEqual(["developer", "observability"]);
		}
		expect(planIncludes("team", "single_sign_on", "business")).toBe(true);
		expect(planIncludes("team", "single_sign_on", "team")).toBe(false);
		expect(planIncludes("team", "single_sign_on")).toBe(false);
		expect(planIncludes("enterprise", "single_sign_on")).toBe(true);
		// The other Enterprise-only features stay Enterprise-only.
		expect(planIncludes("team", "legal_hold", "business")).toBe(false);
	});

	it("treats quantity add-ons as add-ons that grant no module", () => {
		expect(isAddOnKey("extra_apps_monthly")).toBe(true);
		expect(isAddOnKey("saas_team_monthly")).toBe(false);
		const granted = modulesForSubscription({
			effectivePlan: "team",
			plan: "team",
			planKey: "saas_team_monthly",
			addOns: [{ key: "extra_computers_monthly", quantity: 5 }],
			subscribedAt: new Date("2026-12-01T00:00:00Z"),
		});
		expect(granted.modules).toEqual([...SAAS_TIER_MODULES.team]);
	});
});

describe("limits", () => {
	it("uses the tier's defaults (Draft A) when Base316's have not been read", () => {
		const limits = limitsFor({ plan: "team", seats: 1, saasTier: "business" });
		expect(limits).toMatchObject({ devices: 25, productionApps: 10, telemetrySpansPerMonth: 10_000_000, logGbPerMonth: 100, retentionDays: 90 });
	});

	it("uses the stored effective limits where present, defaults elsewhere, ignoring junk", () => {
		const stored = { productionApps: 7, computers: 12, telemetrySpansPerMonth: null, retentionDays: "90", computedAt: "2026-10-29" };
		const limits = limitsFor({ plan: "team", seats: 1, saasTier: "team", storedAllowances: stored });
		expect(limits).toMatchObject({ productionApps: 7, devices: 12, telemetrySpansPerMonth: null, logGbPerMonth: 10, retentionDays: 30 });
		expect(readStoredAllowances("nope")).toBeNull();
		expect(readStoredAllowances({ productionApps: -1 })).toBeNull();
	});

	it("treats an organisation with no subscription as Free", () => {
		expect(limitsFor({ plan: "personal" })).toMatchObject({
			devices: SAAS_ALLOWANCES.free.computers,
			productionApps: 1,
			telemetrySpansPerMonth: 100_000,
		});
	});

	it("gives the apps meter the plan's production apps", () => {
		expect(planAllowances([], 6)).toEqual({ source: "plan", users: null, apps: 6 });
		expect(planAllowances([], null)).toMatchObject({ source: "none", users: null, apps: null });
	});
});

describe("effective allowances", () => {
	// Base316's GET /v1/customers/:id/entitlements rows: the plan's limit plus
	// every addon's on the subscription, already added up by Base316.
	const row = (featureKey: string, limit: number | string | null, allowed = true, reason: string | null = null) => ({
		featureKey,
		allowed,
		reason,
		limit,
	});

	it("is what Base316 evaluates, addons included, with no summing here", () => {
		const allowances = allowancesFromEntitlements("team", [
			row("production_apps", 7),
			row("computers", "15"),
			row("telemetry_spans", 3_000_000),
			row("module_finance", null),
		]);
		expect(allowances).toEqual({ productionApps: 7, computers: 15, telemetrySpansPerMonth: 3_000_000, logGbPerMonth: 10, retentionDays: 30, uptimeMonitors: 10, platformAiTokensPerMonth: 20_000_000, protectionEventsPerMonth: 1_000_000, botCheckSites: 25, botCheckVerificationsPerMonth: 10_000_000, metricSamplesPerMonth: 100_000_000, hosts: null, mailboxes: null, edgeInstances: null, aiAgents: null });
	});

	it("keeps unlimited unlimited, and falls back to the tier where a feature is not granted or unreadable", () => {
		const allowances = allowancesFromEntitlements("business", [
			row("computers", null),
			row("log_gb", "lots"),
			// Not granted: Base316 answers limit null, which is not "unlimited" here.
			row("production_apps", null, false, "ENTITLEMENT_REQUIRED"),
			row("retention_days", null, false, "NO_SUBSCRIPTION"),
		]);
		expect(allowances.computers).toBeNull();
		expect(allowances.logGbPerMonth).toBe(100);
		expect(allowances.productionApps).toBe(10);
		expect(allowances.retentionDays).toBe(90);
	});

	it("reads a limit that is already used up (a refusal for usage, not for the grant)", () => {
		const allowances = allowancesFromEntitlements("team", [row("production_apps", 0, false, "USAGE_LIMIT_EXCEEDED")]);
		expect(allowances.productionApps).toBe(0);
	});
});

describe("the SaaS catalog", () => {
	const plans = saasPlans();
	const addons = saasAddons();
	const byKey = (key: string) => plans.find((p) => p.key === key)!;
	const addonByKey = (key: string) => addons.find((a) => a.key === key)!;
	const featureIds = Object.fromEntries(saasFeatures().map((f) => [f.key, `feat_${f.key}`]));
	const planIds = Object.fromEntries(plans.map((p) => [p.key, `plan_${p.key}`]));

	it("is Free, Team and Business as plans; no add-on is a plan any more", () => {
		expect(plans.map((p) => p.key)).toEqual(["saas_free", "saas_team_monthly", "saas_team_annual", "saas_business_monthly", "saas_business_annual"]);
		expect(plans.some((p) => saasAddOnOf(p.key))).toBe(false);
	});

	it("sells the add-ons as Base316 addons, monthly and annual", () => {
		const quantity = addons.filter((a) => a.model === "PER_UNIT");
		expect(quantity.map((a) => a.key)).toEqual([
			"extra_apps_monthly",
			"extra_apps_annual",
			"extra_computers_monthly",
			"extra_computers_annual",
			"extra_spans_monthly",
			"extra_spans_annual",
			"extra_logs_monthly",
			"extra_logs_annual",
		]);
		for (const addon of quantity) {
			expect(addon).toMatchObject({ kind: "RECURRING", model: "PER_UNIT", intervalCount: 1, selfServe: true, currency: "USD" });
		}
	});

	it("prices the base flat and add-ons per unit, annual at ten months", () => {
		expect(byKey("saas_free").prices).toEqual([]);
		expect(byKey("saas_team_monthly").prices).toEqual([{ model: "FLAT", amount: "49" }]);
		expect(byKey("saas_business_annual").prices).toEqual([{ model: "FLAT", amount: "2990" }]);
		expect(addonByKey("extra_apps_monthly")).toMatchObject({ amount: "19", interval: "MONTH" });
		expect(addonByKey("extra_computers_annual")).toMatchObject({ amount: "70", interval: "YEAR" });
		// OWNER: 2026-11-03 — telemetry $10 to $1, logs $10 to $5.
		expect(addonByKey("extra_spans_monthly")).toMatchObject({ amount: "1", interval: "MONTH" });
		expect(addonByKey("extra_spans_annual")).toMatchObject({ amount: "10", interval: "YEAR" });
		expect(addonByKey("extra_logs_monthly")).toMatchObject({ amount: "5", interval: "MONTH" });
		expect(addonByKey("extra_logs_annual")).toMatchObject({ amount: "50", interval: "YEAR" });
	});

	it("puts each add-on only on the paid tiers billed on its own period (never Free)", () => {
		expect(addonByKey("extra_apps_monthly").planKeys).toEqual(["saas_team_monthly", "saas_business_monthly"]);
		expect(addonByKey("extra_logs_annual").planKeys).toEqual(["saas_team_annual", "saas_business_annual"]);
		expect(addons.some((a) => a.planKeys.includes("saas_free"))).toBe(false);
	});

	it("carries the included amounts as entitlements, and add-ons per unit", () => {
		expect(byKey("saas_team_monthly").entitlements).toEqual(
			expect.arrayContaining([
				{ feature: "production_apps", limit: 3 },
				{ feature: "computers", limit: 5 },
				{ feature: "telemetry_spans", limit: 1_000_000, resetInterval: "MONTH" },
				{ feature: "log_gb", limit: 10, resetInterval: "MONTH" },
				{ feature: "retention_days", limit: 30 },
			])
		);
		expect(addonByKey("extra_apps_monthly").entitlements).toEqual([{ feature: "production_apps", limit: 1, limitPerUnit: true }]);
		expect(addonByKey("extra_computers_annual").entitlements).toEqual([{ feature: "computers", limit: 1, limitPerUnit: true }]);
		expect(addonByKey("extra_spans_monthly").entitlements).toEqual([{ feature: "telemetry_spans", limit: 1_000_000, limitPerUnit: true, resetInterval: "MONTH" }]);
		expect(addonByKey("extra_logs_monthly").entitlements).toEqual([{ feature: "log_gb", limit: 10, limitPerUnit: true, resetInterval: "MONTH" }]);
		expect(byKey("saas_business_monthly").entitlements).toContainEqual({ feature: SAAS_SSO_FEATURE_KEY, enabled: true });
		expect(byKey("saas_team_monthly").entitlements).not.toContainEqual({ feature: SAAS_SSO_FEATURE_KEY, enabled: true });
	});

	it("starts paid tiers with a 14-day no-card trial that falls back to Free", () => {
		const body = saasPlanCreateBody(byKey("saas_team_monthly"), featureIds, "pv_free");
		expect(body).toMatchObject({ trialDays: 14, trialEndAction: "DOWNGRADE", trialDowngradePlanVersionId: "pv_free", publish: true });
		expect(body.entitlements).toContainEqual({ featureId: "feat_production_apps", limit: 3 });
		expect(() => saasPlanCreateBody(byKey("saas_team_monthly"), featureIds, null)).toThrow(/Free plan must exist/);
		expect(() => saasPlanCreateBody(byKey("saas_team_monthly"), {}, "pv_free")).toThrow(/No Base316 feature/);
	});

	it("builds Base316's POST /v1/addons body with feature and plan ids", () => {
		const body = saasAddonCreateBody(addonByKey("extra_spans_annual"), featureIds, planIds);
		expect(body).toEqual({
			key: "extra_spans_annual",
			name: "Extra telemetry",
			description: expect.stringContaining("1,000,000"),
			kind: "RECURRING",
			model: "PER_UNIT",
			currency: "USD",
			amount: "10",
			interval: "YEAR",
			intervalCount: 1,
			selfServe: true,
			planIds: ["plan_saas_team_annual", "plan_saas_business_annual"],
			entitlements: [{ featureId: "feat_telemetry_spans", limit: 1_000_000, limitPerUnit: true, resetInterval: "MONTH" }],
		});
		expect(body).not.toHaveProperty("planKeys");
		// Without its plans an addon would be offered on every plan, Free included: refused.
		expect(() => saasAddonCreateBody(addonByKey("extra_apps_monthly"), featureIds, {})).toThrow(/no Base316 plan/);
		expect(() => saasAddonCreateBody(addonByKey("extra_apps_monthly"), {}, planIds)).toThrow(/No Base316 feature/);
	});

	it("supersedes the per-computer plans and the add-on plans, never the base tiers", () => {
		expect(SUPERSEDED_SELF_SERVE_KEYS).toEqual(expect.arrayContaining(["free", "visibility_monthly", "attribution_annual", "governance_v1"]));
		expect(SUPERSEDED_SELF_SERVE_KEYS.some((key) => key.startsWith("saas_") || key.startsWith("team"))).toBe(false);
		// The quantity add-ons were plans once; the module add-ons never were.
		expect([...SUPERSEDED_ADD_ON_PLAN_KEYS].sort()).toEqual(addons.filter((a) => a.model === "PER_UNIT").map((a) => a.key).sort());
		expect(SUPERSEDED_ADD_ON_PLAN_KEYS.some((key) => key.startsWith("saas_"))).toBe(false);
	});
});

// No Base316 credentials: the dry run must work offline.
const offlineEnv = { PATH: process.env.PATH ?? "", NODE_ENV: "test" } as NodeJS.ProcessEnv;

describe("the catalog sync (--saas)", () => {
	it("dry-runs offline, writing nothing and printing no secret", () => {
		const script = path.join(__dirname, "../../../../scripts/billing/catalogue-sync.js");
		const output = execFileSync(process.execPath, [script, "--saas"], {
			env: offlineEnv,
			encoding: "utf8",
			timeout: 60_000,
		});
		expect(output).toContain("dry-run (offline: Base316 not read)");
		// SHIELD: security-first pricing — the legacy plans and add-ons are reported, never created.
		expect(output).toMatch(/legacy \(not read offline\) saas_team_monthly/);
		expect(output).not.toMatch(/create saas_/);
		expect(output).toMatch(/legacy \(not read offline\) extra_apps_monthly/);
		expect(output).toMatch(/legacy \(not read offline\) extra_bundle_all_annual/);
		expect(output).not.toMatch(/create extra_(apps|computers|spans|logs|engineering|security|cost|compliance_risk|bundle_all|compliance|governance)_/);
		// The security plans, add-ons and plugins are created.
		expect(output).toMatch(/create security_team_monthly\s+Security Team\s+199 flat \/ month/);
		expect(output).toMatch(/add-ons and plugins \(Base316 addons/);
		expect(output).toMatch(/create extra_sec_computers_monthly\s+Extra computer\s+5 per unit \/ month\s+on security_team_monthly\+security_business_monthly\s+computers=1\/unit/);
		expect(output).toMatch(/create extra_plugin_bundle_monthly\s+All three plugins\s+237\.60 flat \/ month/);
		expect(output).toMatch(/create shield360_spans\s+SUM\s+shield360\.telemetry_spans/);
		expect(output).toMatch(/create shield360_protected_apps\s+MAX\s+shield360\.protected_apps/);
		expect(output).toMatch(/create metric_samples\s+METERED/);
		expect(output).toMatch(/publish \(after the plan; not read offline\) security_team_monthly/);
		expect(output).toContain("Legacy four-pillar versions (never published any more): saas_team_monthly not read offline");
		expect(output).toContain("Legacy module add-ons (2026-11-03): not read offline (extra_compliance_monthly");
		expect(output).not.toMatch(/Plans:[\s\S]*create extra_[\s\S]*Add-ons/);
		expect(output).toContain("Add-on plans (replaced by addons): not read offline");
		expect(output).toContain("Nothing was written (dry run).");
	});

	it("refuses --apply without Base316 credentials", () => {
		const script = path.join(__dirname, "../../../../scripts/billing/catalogue-sync.js");
		expect(() =>
			execFileSync(process.execPath, [script, "--saas", "--apply"], { env: offlineEnv, stdio: "pipe", timeout: 60_000 })
		).toThrow();
		expect(() =>
			execFileSync(process.execPath, [script, "--saas", "--apply", "--archive-addon-plans"], { env: offlineEnv, stdio: "pipe", timeout: 60_000 })
		).toThrow();
	});
});
