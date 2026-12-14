import {
	ADD_ON_KEY_PREFIX,
	BUNDLE_DISCOUNTS,
	DESIGN_PARTNER_DISCOUNT,
	FREE_PLAN_KEY,
	MODULE_LIST_PRICES,
	MODULE_SKUS,
	PLANS,
	PRICE_CURRENCY,
	SELF_SERVE_TIERS,
	SELF_SERVE_TIER_ORDER,
	SELF_SERVE_TRIAL_DAYS,
	base316KeyTerms,
	selfServeTierOf,
	skuIntervals,
	skuQuantityUnit,
	type BillingInterval,
	type SelfServeTier,
	// SHIELD: plans (SaaS base + add-ons).
	SAAS_ADD_ONS,
	SAAS_ADD_ON_ORDER,
	SAAS_ALLOWANCES,
	SAAS_ALLOWANCE_FEATURES,
	SAAS_ALLOWANCE_KEYS,
	SAAS_ANNUAL_MONTHS,
	SAAS_FREE_PLAN_KEY,
	SAAS_TIERS,
	SAAS_TIER_MODULES,
	SAAS_TIER_ORDER,
	SAAS_TRIAL_DAYS,
	saasAddOnKey,
	saasAddOnOf,
	saasPlanKey,
	saasTierOf,
	type SaasAllowanceKey,
	// SHIELD: plans (SaaS module add-ons).
	SAAS_MODULE_ADD_ONS,
	SAAS_PILLAR_ADD_ON_ORDER,
	saasModuleAddOnOf,
	saasModuleFeatureKey,
	// SHIELD: four-pillar billing.
	SAAS_LEGACY_MODULE_ADD_ONS,
	SAAS_METERS,
	SAAS_METER_ORDER,
	ANNUAL_ALLOWANCE_MONTHS,
	type SaasMeterId,
	// SHIELD: security-first pricing.
	LEGACY_SAAS_ALLOWANCE_KEYS,
	PLUGIN_ORDER,
	SECURITY_ADD_ON_ORDER,
	SECURITY_ALLOWANCES,
	SECURITY_FREE_PLAN_KEY,
	SECURITY_METER_ORDER,
	SECURITY_TIERS,
	SECURITY_TIER_MODULES,
	STANDALONE_ORDER,
	STANDALONE_PRODUCTS,
	meterUnitPriceFor,
	securityPlanKey,
	standaloneKey,
	standaloneOf,
	EDGE_MARKETPLACE_HOURLY_USD,
	EDGE_MARKETPLACE_METERS,
	EDGE_MARKETPLACE_PLAN_KEY,
	type SaasAllowances,
	type SaasCatalog,
	type SaasTier,
} from "@/lib/base316/plans";
import { MODULE_IDS, type ModuleId } from "@/lib/modules/catalog";

// SHIELD: product modules — the Base316 catalogue Shield360 sells, built from
// the list prices in plans.ts: one plan per tier, SKU and billing interval
// (team_finance_monthly, enterprise_governance_annual, addon_security_annual),
// and the coupons. Pure: scripts/billing/catalogue-sync.mjs sends it to
// Base316 (dry run unless told otherwise), and tests hold it to the prices.
//
// Base316's shapes (apps/api routes/catalog.ts and routes/billing.ts):
//   plan    { key, name, description, currency, interval: MONTH | YEAR,
//             prices: [{ model: FLAT | PER_UNIT | TIERED_GRADUATED, amount,
//             tiers }] } — every price without a featureId is the recurring
//             fee; FLAT ignores the quantity, the others multiply by it
//   coupon  { code, name, type: PERCENTAGE, percentOff, duration: ONCE |
//             REPEATING | FOREVER, durationInPeriods }
//
// One subscription carries one quantity. A SKU's quantity counts its per-unit
// modules' shared unit (skuQuantityUnit): monitored employees for Finance,
// Security and the bundles, developers for Developer. The Complete bundle's
// developers are an addon_developer subscription with the bundle's coupon.

export const TIERS = ["team", "enterprise", "addon"] as const;
export type CatalogueTier = (typeof TIERS)[number];

export type Base316Tier = { upTo: number | null; unitAmount?: string; flatAmount?: string };

export type Base316Price =
	| { model: "FLAT"; amount: string }
	| { model: "PER_UNIT"; amount: string }
	| { model: "TIERED_GRADUATED"; tiers: Base316Tier[] };

export type CataloguePlan = {
	key: string;
	name: string;
	description: string;
	currency: string;
	interval: "MONTH" | "YEAR";
	prices: Base316Price[];
	/** Not sent to Base316: what the key grants, for the dry run and tests. */
	modules: readonly ModuleId[];
	/** Not sent: what the quantity counts. */
	quantityUnit: string | null;
};

export type CatalogueCoupon = {
	code: string;
	name: string;
	type: "PERCENTAGE";
	percentOff: number;
	duration: "ONCE" | "REPEATING" | "FOREVER";
	durationInPeriods?: number;
};

const MODULE_LABELS: Record<ModuleId, string> = {
	developer: "Developer",
	observability: "App observability",
	finance: "Finance",
	compliance: "Compliance",
	security: "Security",
};
const SKU_LABELS: Record<string, string> = { ...MODULE_LABELS, governance: "Governance", complete: "Complete" };
const TIER_LABELS: Record<CatalogueTier, string> = { team: "Team", enterprise: "Enterprise", addon: "Add-on" };
const UNIT_LABELS: Record<string, string> = { developer: "per developer", monitored_employee: "per monitored employee" };

/** Money as Base316 takes it: a decimal string, cents at most. */
export const money = (value: number) => {
	const cents = Math.round(value * 100);
	return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
};

const monthsOf = (interval: BillingInterval, annualMonths: number) => (interval === "monthly" ? 1 : annualMonths);

/**
 * The recurring prices for a SKU on one interval, with the bundle discount.
 * Per-organisation modules are one FLAT price; per-unit modules in the SKU's
 * quantity unit are summed into one per-unit price; a minimum (Finance) makes
 * that price graduated, its first tier a flat charge covering the units the
 * minimum pays for. Modules in another unit (Complete's developers) are not
 * priced here.
 */
export function skuPrices(sku: string, interval: BillingInterval): Base316Price[] {
	const modules = MODULE_SKUS[sku];
	if (!modules) throw new Error(`Unknown SKU ${sku}`);
	const keep = 1 - (BUNDLE_DISCOUNTS[sku] ?? 0);
	const unit = skuQuantityUnit(sku);
	let flat = 0;
	let perUnit = 0;
	let floorUnits = 0;
	let floorRate = 0;
	for (const id of modules) {
		const price = MODULE_LIST_PRICES[id];
		if (price.unit === "organisation") {
			flat += (price.flatAnnual ?? 0) * (interval === "annual" ? 1 : 1 / 12);
			continue;
		}
		if (price.unit !== unit || price.perUnitMonthly === null) continue;
		const rate = price.perUnitMonthly * monthsOf(interval, price.annualMonths);
		perUnit += rate;
		if (price.minimumMonthly) {
			// Finance: the minimum is what this many units would cost.
			floorUnits = Math.max(floorUnits, Math.ceil(price.minimumMonthly / price.perUnitMonthly));
			floorRate += rate;
		}
	}
	const prices: Base316Price[] = [];
	if (flat > 0) prices.push({ model: "FLAT", amount: money(flat * keep) });
	if (perUnit > 0) {
		if (floorUnits > 0) {
			prices.push({
				model: "TIERED_GRADUATED",
				tiers: [
					// Up to the minimum's units: the minimum, plus the other modules' rate.
					{ upTo: floorUnits, flatAmount: money(floorUnits * floorRate * keep), unitAmount: money((perUnit - floorRate) * keep) },
					{ upTo: null, unitAmount: money(perUnit * keep) },
				],
			});
		} else {
			prices.push({ model: "PER_UNIT", amount: money(perUnit * keep) });
		}
	}
	return prices;
}

export function planKeyFor(tier: CatalogueTier, sku: string, interval: BillingInterval): string {
	return tier === "addon" ? `${ADD_ON_KEY_PREFIX}${sku}_${interval}` : `${tier}_${sku}_${interval}`;
}

/** Every plan Shield360 sells through Base316 beside Personal and the legacy keys. */
export function cataloguePlans(): CataloguePlan[] {
	const plans: CataloguePlan[] = [];
	for (const tier of TIERS) {
		for (const sku of Object.keys(MODULE_SKUS)) {
			for (const interval of skuIntervals(sku)) {
				const key = planKeyFor(tier, sku, interval);
				const terms = base316KeyTerms(key);
				if (terms.kind === "unknown") throw new Error(`The catalog made a key plans.ts cannot read: ${key}`);
				const unit = skuQuantityUnit(sku);
				const discount = BUNDLE_DISCOUNTS[sku];
				plans.push({
					key,
					name: `${TIER_LABELS[tier]} — ${SKU_LABELS[sku]} (${interval})`,
					description: [
						`Shield360 ${SKU_LABELS[sku]}: ${terms.modules.map((m) => MODULE_LABELS[m]).join(", ")}.`,
						unit ? `Quantity is ${UNIT_LABELS[unit]}.` : "Priced per organization.",
						discount ? `${Math.round(discount * 100)}% off the modules' list prices.` : "",
					]
						.filter(Boolean)
						.join(" "),
					currency: PRICE_CURRENCY,
					interval: interval === "monthly" ? "MONTH" : "YEAR",
					prices: skuPrices(sku, interval),
					modules: terms.modules,
					quantityUnit: unit,
				});
			}
		}
	}
	return plans;
}

export const DESIGN_PARTNER_COUPONS = {
	monthly: "S360-DESIGN-PARTNER-MONTHLY",
	annual: "S360-DESIGN-PARTNER-ANNUAL",
} as const;

/** The Complete bundle's discount, for its developers' addon_developer subscription. */
export const COMPLETE_DEVELOPER_COUPON = "S360-COMPLETE-DEVELOPERS";

export function catalogueCoupons(): CatalogueCoupon[] {
	const { percentOff, months } = DESIGN_PARTNER_DISCOUNT;
	return [
		{
			code: DESIGN_PARTNER_COUPONS.monthly,
			name: `Design partner: ${percentOff}% off the first ${months} months`,
			type: "PERCENTAGE",
			percentOff,
			duration: "REPEATING",
			durationInPeriods: months,
		},
		{
			code: DESIGN_PARTNER_COUPONS.annual,
			name: `Design partner: ${percentOff}% off the first year`,
			type: "PERCENTAGE",
			percentOff,
			duration: "REPEATING",
			durationInPeriods: Math.max(1, Math.round(months / 12)),
		},
		{
			code: COMPLETE_DEVELOPER_COUPON,
			name: `Complete bundle: ${Math.round(BUNDLE_DISCOUNTS.complete * 100)}% off its developers`,
			type: "PERCENTAGE",
			percentOff: Math.round(BUNDLE_DISCOUNTS.complete * 100),
			duration: "FOREVER",
		},
	];
}

/** What Base316's POST /v1/plans takes for a catalogue plan. */
export function planCreateBody(plan: CataloguePlan, publish: boolean) {
	return {
		key: plan.key,
		name: plan.name,
		description: plan.description,
		currency: plan.currency,
		interval: plan.interval,
		intervalCount: 1,
		prices: plan.prices,
		publish,
	};
}

// ------------------------------------------------------- self-serve plans
//
// SHIELD: plans — what the Billing page sells (plans.ts SELF_SERVE_TIERS):
// Free, and Visibility, Attribution and Governance monthly and annual, priced
// per computer. The features are what the plan cards and Base316's checkout
// list; Shield360 grants by plan key (base316KeyTerms), never by them.

export type CatalogueFeature = { key: string; name: string; description: string };

export type SelfServePlan = {
	key: string;
	name: string;
	description: string;
	currency: string;
	interval: "MONTH" | "YEAR";
	/** Empty for Free: a plan with no prices needs no card. */
	prices: Base316Price[];
	/** Feature keys the plan lists. */
	features: string[];
	/** The 14-day no-card trial, falling back to Free. Null for Free itself. */
	trial: { days: number; fallbackKey: string } | null;
	modules: readonly ModuleId[];
};

export const SELF_SERVE_FEATURES: CatalogueFeature[] = [
	{ key: "ai_cost_total", name: "Total AI cost", description: "What AI is costing the organization, in total." },
	{ key: "shadow_ai_preview", name: "Shadow AI discovery (read-only)", description: "Which AI tools are in use, on whose machines." },
	{ key: "cost_attribution", name: "Cost by person, team and project", description: "Whose AI spend it is." },
	{ key: "subscription_coverage", name: "What subscriptions already cover", description: "Usage set against the seats already paid for." },
	{ key: "shadow_ai_discovery", name: "Shadow AI discovery", description: "Every AI app, account and runtime, with policies to act on them." },
	{ key: "provider_connections", name: "Provider connections", description: "Billing and usage from the AI providers, connected." },
	{ key: "repository_cost_scanning", name: "Repository cost scanning", description: "What AI-written code cost, by repository." },
	{ key: "sensitive_data_detection", name: "Sensitive-data detection", description: "What sensitive data reached which model, and what was stopped." },
	{ key: "evidence_export", name: "Evidence export", description: "Signed evidence packages for auditors." },
	{ key: "legal_hold", name: "Legal hold", description: "Preserve records against deletion for a matter." },
];

const FREE_FEATURES = ["ai_cost_total", "shadow_ai_preview"];
const TIER_FEATURES: Record<SelfServeTier, string[]> = {
	visibility: ["ai_cost_total", "cost_attribution", "subscription_coverage"],
	attribution: ["ai_cost_total", "cost_attribution", "subscription_coverage", "shadow_ai_discovery", "provider_connections", "repository_cost_scanning"],
	governance: [
		"ai_cost_total",
		"cost_attribution",
		"subscription_coverage",
		"shadow_ai_discovery",
		"provider_connections",
		"repository_cost_scanning",
		"sensitive_data_detection",
		"evidence_export",
		"legal_hold",
	],
};

/** Annual is ten months of the monthly price. */
const SELF_SERVE_ANNUAL_MONTHS = 10;

export function selfServePlans(): SelfServePlan[] {
	const plans: SelfServePlan[] = [
		{
			key: FREE_PLAN_KEY,
			name: "Free",
			description: "One computer: total AI cost and a read-only view of the AI in use.",
			currency: PRICE_CURRENCY,
			interval: "MONTH",
			prices: [],
			features: FREE_FEATURES,
			trial: null,
			modules: PLANS.personal.modules,
		},
	];
	for (const tier of SELF_SERVE_TIER_ORDER) {
		const definition = SELF_SERVE_TIERS[tier];
		for (const interval of ["monthly", "annual"] as const) {
			const key = `${tier}_${interval}`;
			if (selfServeTierOf(key) !== tier) throw new Error(`The catalog made a key plans.ts cannot read: ${key}`);
			const months = interval === "monthly" ? 1 : SELF_SERVE_ANNUAL_MONTHS;
			plans.push({
				key,
				name: definition.name,
				description: definition.description,
				currency: PRICE_CURRENCY,
				interval: interval === "monthly" ? "MONTH" : "YEAR",
				// Per computer: the subscription's quantity is enrolled computers.
				prices: [{ model: "PER_UNIT", amount: money(definition.monthlyPerComputer * months) }],
				features: TIER_FEATURES[tier],
				trial: { days: SELF_SERVE_TRIAL_DAYS, fallbackKey: FREE_PLAN_KEY },
				modules: definition.modules,
			});
		}
	}
	return plans;
}

/**
 * What Base316's POST /v1/plans takes for a self-serve plan, given the ids
 * Base316 gave the features and the Free plan's published version (the trial
 * falls back to it). Published at once: these are what the Billing page sells.
 */
export function selfServePlanCreateBody(plan: SelfServePlan, featureIds: Record<string, string>, freeVersionId: string | null) {
	const missing = plan.features.filter((key) => !featureIds[key]);
	if (missing.length) throw new Error(`No Base316 feature for ${missing.join(", ")}`);
	if (plan.trial && !freeVersionId) throw new Error(`${plan.key}: the Free plan must exist before a trial can fall back to it`);
	return {
		key: plan.key,
		name: plan.name,
		description: plan.description,
		currency: plan.currency,
		interval: plan.interval,
		intervalCount: 1,
		prices: plan.prices,
		entitlements: plan.features.map((key) => ({ featureId: featureIds[key], enabled: true })),
		...(plan.trial
			? { trialDays: plan.trial.days, trialEndAction: "DOWNGRADE" as const, trialDowngradePlanVersionId: freeVersionId }
			: {}),
		publish: true,
	};
}

// ------------------------------------------------------------- SaaS plans
//
// SHIELD: plans (SaaS base + add-ons, OWNER: 2026-10-29). What the Billing
// page sells on the hosted product (plans.ts SAAS_TIERS, SAAS_ADD_ONS,
// SAAS_MODULE_ADD_ONS): saas_free, saas_team_* and saas_business_* (monthly
// and annual) as plans, and the quantity and module add-ons extra_<add-on>_*
// (module add-ons since 2026-11-03) as Base316 ADDONS on the same
// subscription (Base316 allows one live subscription per customer, so an
// add-on plan would replace the base plan). Base316 is the source of truth
// for the prices AND the included amounts: each amount is a QUANTITY feature
// with a plan entitlement `limit`; an addon carries the same feature with
// `limitPerUnit`, and Base316 adds base + Σ quantity × unit into the
// customer's effective entitlements (plans.ts allowancesFromEntitlements
// reads them). These are only the seed: the sync creates what is missing and
// never changes what exists.

export type SaasFeature = CatalogueFeature & { type: "BOOLEAN" | "QUANTITY" | "METERED"; /** SHIELD: four-pillar billing — a METERED feature's meter key. */ meter?: string };

const MONTHLY: SaasAllowanceKey[] = ["telemetrySpansPerMonth", "logGbPerMonth", "platformAiTokensPerMonth", "protectionEventsPerMonth", "botCheckVerificationsPerMonth", "metricSamplesPerMonth"];

const ALLOWANCE_FEATURE_TEXT: Record<SaasAllowanceKey, { name: string; description: string }> = {
	// SHIELD: four-pillar billing — the included protected apps (Security); the feature key stays production_apps.
	productionApps: { name: "Protected apps", description: "Apps or services with an Edge route or a runtime protection (RASP) SDK reporting in the month. Replicas and Edge instances do not count." },
	computers: { name: "Computers", description: "Computers with the Shield360 collector or browser extension enrolled." },
	telemetrySpansPerMonth: { name: "Telemetry spans per month", description: "Application telemetry spans stored each month." },
	logGbPerMonth: { name: "Logs per month (GB)", description: "Application log volume each month, in GB." },
	retentionDays: { name: "Data retention (days)", description: "How long telemetry is kept." },
	// SHIELD: uptime monitoring.
	uptimeMonitors: { name: "Uptime monitors", description: "HTTP(S) uptime checks run from Shield360's servers." },
	// SHIELD: hosted fair use.
	platformAiTokensPerMonth: { name: "AI tokens per month", description: "Model tokens the hosted AI features (analyst, investigations, drafts) may use each month." },
	// SHIELD: free app protection.
	protectionEventsPerMonth: { name: "WAF & RASP events per month", description: "WAF and runtime protection (RASP) events stored each month on the free tool. Protection keeps running past it." },
	// SHIELD: Shield360 Bot Check.
	botCheckSites: { name: "Bot Check sites", description: "Shield360 Bot Check site keys, across the organization's environments." },
	botCheckVerificationsPerMonth: { name: "Bot Check checks per month", description: "Bot Check siteverify calls each month, across the organization's sites." },
	// SHIELD: four-pillar billing — a METERED feature (SAAS_METERS.metricSamples).
	metricSamplesPerMonth: { name: "Metric samples per month", description: "Metric data points stored each month; above the included amount, billed per million." },
	// SHIELD: security-first pricing — the covered types added 2026-11-20.
	hosts: { name: "Servers", description: "Servers or Kubernetes nodes with the Shield360 host agent." },
	mailboxes: { name: "Mailboxes", description: "Distinct Microsoft 365 or Google mailboxes Email Security monitored over the last 30 days." },
	edgeInstances: { name: "Edge instances", description: "Shield360 Edge instances managed from the console. Edge Community on Free is not counted." },
	aiAgents: { name: "AI agents", description: "AI agents with a Shield360 identity (gateway, passport, rogue score, kill switch)." },
};

/** SHIELD: four-pillar billing — an allowance whose feature is a meter's METERED feature, not a QUANTITY one. */
const meteredFeatureKeys = new Set(SECURITY_METER_ORDER.map((id) => SAAS_METERS[id].feature));

/** The Base316 feature that lists a module on a plan (defined in plans.ts, which reads it back). */
export { saasModuleFeatureKey };
export const SAAS_SSO_FEATURE_KEY = "single_sign_on";
/** SHIELD: security-first pricing — listed on Business (Shield360 grants it by key, plans.ts SECURITY_TIERS). */
export const SAAS_RED_TEAM_FEATURE_KEY = "red_team";

export function saasFeatures(): SaasFeature[] {
	return [
		...SAAS_ALLOWANCE_KEYS.filter((key) => !meteredFeatureKeys.has(SAAS_ALLOWANCE_FEATURES[key])).map((key) => ({
			key: SAAS_ALLOWANCE_FEATURES[key],
			...ALLOWANCE_FEATURE_TEXT[key],
			type: "QUANTITY" as const,
		})),
		// SHIELD: four-pillar billing — the metered features, each backed by its meter (saasMeters).
		// SHIELD: security-first pricing — every meter; the price is on each plan version.
		...SECURITY_METER_ORDER.map((id) => ({
			key: SAAS_METERS[id].feature,
			name: SAAS_METERS[id].featureName,
			description: `Billed per ${SAAS_METERS[id].unit === "GB" ? "GB" : "unit"} above the plan's included amount, at the plan version's price.`,
			type: "METERED" as const,
			meter: SAAS_METERS[id].meterKey,
		})),
		...MODULE_IDS.map((id) => ({
			key: saasModuleFeatureKey(id),
			name: MODULE_LABELS[id],
			description: `The Shield360 ${MODULE_LABELS[id]} module.`,
			type: "BOOLEAN" as const,
		})),
		{ key: SAAS_SSO_FEATURE_KEY, name: "Single sign-on", description: "Sign in through your own identity provider.", type: "BOOLEAN" as const },
		{ key: SAAS_RED_TEAM_FEATURE_KEY, name: "Red team", description: "Safe, scoped attack runs against your own apps.", type: "BOOLEAN" as const },
	];
}

export type SaasEntitlement = { feature: string; enabled?: boolean; limit?: number | null; limitPerUnit?: boolean; resetInterval?: "MONTH" };

export type SaasPlan = {
	key: string;
	name: string;
	description: string;
	currency: string;
	interval: "MONTH" | "YEAR";
	kind: "base";
	prices: Base316Price[];
	entitlements: SaasEntitlement[];
	/** The 14-day no-card trial, falling back to Free. Null for Free. */
	trial: { days: number; fallbackKey: string } | null;
	modules: readonly ModuleId[];
};

const allowanceEntitlement = (key: SaasAllowanceKey, limit: number | null, perUnit = false): SaasEntitlement => ({
	feature: SAAS_ALLOWANCE_FEATURES[key],
	limit,
	...(perUnit ? { limitPerUnit: true } : {}),
	...(MONTHLY.includes(key) ? { resetInterval: "MONTH" as const } : {}),
});

export function saasPlans(): SaasPlan[] {
	const plans: SaasPlan[] = [];
	for (const tier of SAAS_TIER_ORDER) {
		const definition = SAAS_TIERS[tier];
		const allowances = SAAS_ALLOWANCES[tier];
		const entitlements: SaasEntitlement[] = [
			// SHIELD: security-first pricing — exactly what the legacy plans were created with.
			...LEGACY_SAAS_ALLOWANCE_KEYS.map((key) => allowanceEntitlement(key, allowances[key])),
			...SAAS_TIER_MODULES[tier].map((id) => ({ feature: saasModuleFeatureKey(id), enabled: true })),
			...(definition.features.includes("single_sign_on") ? [{ feature: SAAS_SSO_FEATURE_KEY, enabled: true }] : []),
		];
		const intervals: BillingInterval[] = tier === "free" ? ["monthly"] : ["monthly", "annual"];
		for (const interval of intervals) {
			const key = saasPlanKey(tier, interval);
			if (saasTierOf(key)?.tier !== tier) throw new Error(`The catalog made a key plans.ts cannot read: ${key}`);
			const months = interval === "monthly" ? 1 : SAAS_ANNUAL_MONTHS;
			plans.push({
				key,
				name: definition.name,
				description: definition.description,
				currency: PRICE_CURRENCY,
				interval: interval === "monthly" ? "MONTH" : "YEAR",
				kind: "base",
				// Flat: the base fee is the same however many units; add-ons carry the quantity.
				prices: definition.monthlyBase > 0 ? [{ model: "FLAT", amount: money(definition.monthlyBase * months) }] : [],
				entitlements,
				trial: tier === "free" ? null : { days: SAAS_TRIAL_DAYS, fallbackKey: SAAS_FREE_PLAN_KEY },
				modules: SAAS_TIER_MODULES[tier],
			});
		}
	}
	return plans;
}

/**
 * A SaaS add-on as a Base316 addon (POST /v1/addons): recurring, sold for
 * the plan's own period (monthly or annual at SAAS_ANNUAL_MONTHS), bought by
 * end users (`selfServe`), only on the paid tiers of that period (`planKeys`,
 * sent as Base316 plan ids). A quantity add-on is per unit and grants
 * `limitPerUnit` of its allowance per unit. SHIELD: plans (SaaS module
 * add-ons) — a module add-on is flat (bought once, on or off) and enables its
 * modules' `module_<id>` features.
 */
export type SaasAddon = {
	key: string;
	name: string;
	description: string;
	kind: "RECURRING";
	model: "PER_UNIT" | "FLAT";
	currency: string;
	/** Per unit, per `interval`. */
	amount: string;
	interval: "MONTH" | "YEAR";
	intervalCount: 1;
	selfServe: true;
	/** Not sent: the plans it may go on, by key (sent as `planIds`). */
	planKeys: string[];
	entitlements: SaasEntitlement[];
};

export function saasAddons(): SaasAddon[] {
	const addons: SaasAddon[] = [];
	for (const addOn of SAAS_ADD_ON_ORDER) {
		const definition = SAAS_ADD_ONS[addOn];
		for (const interval of ["monthly", "annual"] as const) {
			const key = saasAddOnKey(addOn, interval);
			if (saasAddOnOf(key)?.addOn !== addOn) throw new Error(`The catalog made a key plans.ts cannot read: ${key}`);
			const months = interval === "monthly" ? 1 : SAAS_ANNUAL_MONTHS;
			addons.push({
				key,
				name: definition.name,
				description: `Adds ${definition.unitAmount.toLocaleString("en-US")} to the ${ALLOWANCE_FEATURE_TEXT[definition.allowance].name.toLowerCase()} allowance per unit. For Team and Business.`,
				kind: "RECURRING",
				model: "PER_UNIT",
				currency: PRICE_CURRENCY,
				amount: money(definition.monthlyPerUnit * months),
				interval: interval === "monthly" ? "MONTH" : "YEAR",
				intervalCount: 1,
				selfServe: true,
				// The paid tiers billed on the same period: Base316 refuses an addon whose period differs.
				planKeys: SAAS_TIER_ORDER.filter((tier) => tier !== "free").map((tier) => saasPlanKey(tier, interval)),
				entitlements: [allowanceEntitlement(definition.allowance, definition.unitAmount, true)],
			});
		}
	}
	// SHIELD: plans (SaaS module add-ons) — the four pillars and the bundle.
	// SHIELD: four-pillar billing — only those on sale; the legacy ones exist and are archived, never re-created.
	for (const addOn of SAAS_PILLAR_ADD_ON_ORDER) {
		const definition = SAAS_MODULE_ADD_ONS[addOn];
		for (const interval of ["monthly", "annual"] as const) {
			const key = saasAddOnKey(addOn, interval);
			if (saasModuleAddOnOf(key)?.addOn !== addOn) throw new Error(`The catalog made a key plans.ts cannot read: ${key}`);
			const months = interval === "monthly" ? 1 : SAAS_ANNUAL_MONTHS;
			addons.push({
				key,
				name: definition.name,
				description: `${definition.description} Adds ${definition.modules.map((id) => MODULE_LABELS[id]).join(", ")}. For Team and Business.`,
				kind: "RECURRING",
				// Flat: on or off; a quantity above 1 would charge nothing more.
				model: "FLAT",
				currency: PRICE_CURRENCY,
				amount: money(definition.monthly * months),
				interval: interval === "monthly" ? "MONTH" : "YEAR",
				intervalCount: 1,
				selfServe: true,
				planKeys: SAAS_TIER_ORDER.filter((tier) => tier !== "free").map((tier) => saasPlanKey(tier, interval)),
				entitlements: definition.modules.map((id) => ({ feature: saasModuleFeatureKey(id), enabled: true })),
			});
		}
	}
	return addons;
}

/**
 * What Base316's POST /v1/addons takes for a SaaS add-on, given the ids
 * Base316 gave the features and the plans. Every plan it names must exist:
 * an addon sent with no planIds would be offered on every plan, Free included.
 */
export function saasAddonCreateBody(addon: SaasAddon, featureIds: Record<string, string>, planIds: Record<string, string>) {
	const missingFeatures = addon.entitlements.map((e) => e.feature).filter((key) => !featureIds[key]);
	if (missingFeatures.length) throw new Error(`No Base316 feature for ${missingFeatures.join(", ")}`);
	const missingPlans = addon.planKeys.filter((key) => !planIds[key]);
	if (missingPlans.length || !addon.planKeys.length) throw new Error(`${addon.key}: no Base316 plan for ${missingPlans.join(", ") || "any tier"}`);
	return {
		key: addon.key,
		name: addon.name,
		description: addon.description,
		kind: addon.kind,
		model: addon.model,
		currency: addon.currency,
		amount: addon.amount,
		interval: addon.interval,
		intervalCount: addon.intervalCount,
		selfServe: addon.selfServe,
		planIds: addon.planKeys.map((key) => planIds[key]),
		entitlements: addon.entitlements.map(({ feature, ...rest }) => ({ featureId: featureIds[feature], ...rest })),
	};
}

/**
 * The `extra_` add-on PLANS the first SaaS catalogue created (2026-10-29),
 * replaced by addons because a second plan replaces the first: archived by
 * `--saas --archive-addon-plans`, never deleted.
 */
export const SUPERSEDED_ADD_ON_PLAN_KEYS: readonly string[] = Object.freeze(
	SAAS_ADD_ON_ORDER.flatMap((addOn) => [saasAddOnKey(addOn, "monthly"), saasAddOnKey(addOn, "annual")])
);

/**
 * What Base316's POST /v1/plans takes for a SaaS plan, given the ids Base316
 * gave the features and the Free plan's published version (the trials fall
 * back to it). Published at once: these are what the Billing page sells.
 */
export function saasPlanCreateBody(plan: SaasPlan, featureIds: Record<string, string>, freeVersionId: string | null) {
	const missing = plan.entitlements.map((e) => e.feature).filter((key) => !featureIds[key]);
	if (missing.length) throw new Error(`No Base316 feature for ${missing.join(", ")}`);
	if (plan.trial && !freeVersionId) throw new Error(`${plan.key}: the Free plan must exist before a trial can fall back to it`);
	return {
		key: plan.key,
		name: plan.name,
		description: plan.description,
		currency: plan.currency,
		interval: plan.interval,
		intervalCount: 1,
		prices: plan.prices,
		entitlements: plan.entitlements.map(({ feature, ...rest }) => ({ featureId: featureIds[feature], ...rest })),
		...(plan.trial
			? { trialDays: plan.trial.days, trialEndAction: "DOWNGRADE" as const, trialDowngradePlanVersionId: freeVersionId }
			: {}),
		publish: true,
	};
}

/**
 * The per-computer self-serve plans the SaaS tiers replace (2026-10-29):
 * archived by `--saas --archive-superseded`, never deleted, so a
 * subscription to one keeps resolving (plans.ts still reads the keys).
 */
export const SUPERSEDED_SELF_SERVE_KEYS: readonly string[] = Object.freeze([
	FREE_PLAN_KEY,
	...SELF_SERVE_TIER_ORDER.flatMap((tier) => [`${tier}_monthly`, `${tier}_annual`, `${tier}_v1`]),
]);

// ------------------------------------------------------ four-pillar billing
//
// SHIELD: four-pillar billing (OWNER: 2026-11-18). Base316 prices usage only
// on plan versions, so the overage is a new published version of the Team and
// Business plans, monthly AND annual: the same flat fee and entitlements, plus
// each meter's METERED feature with the included amount as its `limit` and a
// PER_UNIT price above it. Created with propagation AUTO (never MIGRATE_NOW):
// existing subscribers stay on the version they bought until Base316 moves
// them at their own renewal.
//
// Annual (OWNER: 2026-11-18): Base316 bills usage in arrears at the end of the
// annual period, so the year's allowance is the monthly one × 12 for spans,
// log GB and metric samples (resetInterval YEAR), at the same per-unit rates.
// Protected apps and computers stay monthly counts (MAX over the year) at the
// annual price of a unit (× SAAS_ANNUAL_MONTHS, as the add-ons are priced).
// Settings → Billing shows the year to date against the year's allowance and
// the projected year-end overage, and alerts at 80% / 100% of it.

/** A Base316 meter (POST /v1/meters). */
export type SaasMeter = { key: string; name: string; unit: string; eventName: string; aggregation: "SUM" | "MAX"; valueProperty: "value"; description: string };

export function saasMeters(): SaasMeter[] {
	return SECURITY_METER_ORDER.map((id: SaasMeterId) => {
		const m = SAAS_METERS[id];
		return {
			key: m.meterKey,
			name: m.featureName,
			unit: m.unit,
			eventName: m.event,
			aggregation: m.aggregation,
			valueProperty: "value" as const,
			description:
				m.aggregation === "SUM"
					? `Shield360 reports each UTC day's ${m.unit} once (a delta, never a running total).`
					: `Shield360 reports the calendar month's distinct ${m.unit} so far, once a day.`,
		};
	});
}

/** The plan keys that get a metered version: Team and Business, monthly and annual. */
export const SAAS_PILLAR_VERSION_PLAN_KEYS: readonly string[] = Object.freeze(
	SAAS_TIER_ORDER.filter((tier) => tier !== "free").flatMap((tier) => [saasPlanKey(tier, "monthly"), saasPlanKey(tier, "annual")])
);

/** A meter's price per unit on a version: SUM meters the same rate either way; a counted unit (MAX) is a year's price on annual. */
export function meteredUnitPrice(id: SaasMeterId, annual: boolean): string {
	const m = SAAS_METERS[id];
	if (!annual || m.aggregation === "SUM") return m.unitPrice;
	return money(Number(m.unitPrice) * SAAS_ANNUAL_MONTHS);
}

/** A meter's included amount on a version: a SUM meter's year is the month × 12 on annual; a count stays a month's. */
export function meteredIncluded(id: SaasMeterId, monthly: number | null, annual: boolean): number | null {
	if (monthly === null || !annual || SAAS_METERS[id].aggregation !== "SUM") return monthly;
	return monthly * ANNUAL_ALLOWANCE_MONTHS;
}

/** The METERED features a pillar version prices (one per meter). */
export const SAAS_METERED_FEATURE_KEYS: readonly string[] = Object.freeze(SAAS_METER_ORDER.map((id) => SAAS_METERS[id].feature));

/**
 * What Base316's POST /v1/plans/:id/versions takes for a tier's metered
 * version, given the feature ids and the Free plan's published version.
 */
export function saasPillarVersionBody(planKey: string, featureIds: Record<string, string>, freeVersionId: string | null) {
	const plan = saasPlans().find((p) => p.key === planKey);
	const tier = saasTierOf(planKey)?.tier;
	if (!plan || !tier || tier === "free") throw new Error(`${planKey} does not get a metered version`);
	const annual = plan.interval === "YEAR";
	const allowances = SAAS_ALLOWANCES[tier];
	const entitlements: (SaasEntitlement | { feature: string; limit: number | null; resetInterval: "MONTH" | "YEAR" })[] = [
		...plan.entitlements.filter((e) => !SAAS_METERED_FEATURE_KEYS.includes(e.feature)),
		...SAAS_METER_ORDER.map((id) => ({
			feature: SAAS_METERS[id].feature,
			limit: meteredIncluded(id, allowances[SAAS_METERS[id].allowance], annual),
			resetInterval: annual ? ("YEAR" as const) : ("MONTH" as const),
		})),
	];
	const missing = entitlements.map((e) => e.feature).filter((key) => !featureIds[key]);
	if (missing.length) throw new Error(`No Base316 feature for ${missing.join(", ")}`);
	if (plan.trial && !freeVersionId) throw new Error(`${plan.key}: the Free plan must exist before a trial can fall back to it`);
	return {
		currency: plan.currency,
		interval: plan.interval,
		intervalCount: 1,
		prices: [...plan.prices, ...SAAS_METER_ORDER.map((id) => ({ model: "PER_UNIT" as const, featureId: featureIds[SAAS_METERS[id].feature], amount: meteredUnitPrice(id, annual) }))],
		entitlements: entitlements.map(({ feature, ...rest }) => ({ featureId: featureIds[feature], ...rest })),
		...(plan.trial
			? { trialDays: plan.trial.days, trialEndAction: "DOWNGRADE" as const, trialDowngradePlanVersionId: freeVersionId }
			: {}),
		// Never MIGRATE_NOW: existing subscribers keep the version they bought.
		propagation: "AUTO" as const,
		publish: true,
	};
}

/** Whether a Base316 plan version already prices the meters (so the sync does not publish another). */
export function versionHasMeteredPrices(
	version: { prices?: readonly unknown[] } | null | undefined,
	featureIds: Record<string, string>,
	// SHIELD: security-first pricing — the security versions price every meter.
	keys: readonly string[] = SAAS_METERED_FEATURE_KEYS
): boolean {
	const priced = new Set((version?.prices || []).map((p) => (p && typeof p === "object" ? (p as { featureId?: unknown }).featureId : null)).filter(Boolean));
	return keys.every((key) => featureIds[key] && priced.has(featureIds[key]));
}

/** SHIELD: four-pillar billing — the module add-ons no longer sold: archived by `--saas --archive-legacy-addons`, never deleted. */
export const LEGACY_MODULE_ADD_ON_KEYS: readonly string[] = Object.freeze(
	SAAS_LEGACY_MODULE_ADD_ONS.flatMap((addOn) => [saasAddOnKey(addOn, "monthly"), saasAddOnKey(addOn, "annual")])
);

// SHIELD: four-pillar billing — what keeps existing subscribers on the version
// they bought when a metered version is published (Base316 main a40d556,
// packages/platform/lib/catalog/plan-migrations.ts resolvePolicy):
//
//   POST /v1/plans/:id/versions takes `propagation` (GRANDFATHER | AUTO |
//   MIGRATE_NOW | MIGRATE_AT_PERIOD_END); omitted, the plan's
//   `defaultPropagation` applies (GRANDFATHER unless someone changed it).
//   AUTO moves subscribers now only when the change is LATERAL (an identical
//   price set and nothing taken away); otherwise it grandfathers them.
//   MIGRATE_NOW refuses a non-lateral change; MIGRATE_AT_PERIOD_END from a
//   publish answers PREVIEW_REQUIRED. The answer carries
//   `propagation: { ok, result: { policy, migrated, scheduled, ... } }`.
//
// A metered version adds PER_UNIT prices, so it is never lateral, and AUTO
// resolves to GRANDFATHER. The sync still refuses to publish unless it can see
// that: the plan says what its default is, and the default is GRANDFATHER or
// AUTO (so a Base316 that dropped `propagation` would still not move anyone),
// and the new price set differs from the published one. After publishing it
// checks Base316's answer moved nobody (propagationOutcome).

const SAFE_PROPAGATIONS = new Set(["GRANDFATHER", "AUTO"]);

type PlanDetail = { defaultPropagation?: unknown; versions?: { status?: string; version?: number; prices?: unknown[] }[] };

const priceKey = (p: unknown) => {
	const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
	return `${String(o.model ?? "")}|${String(o.featureId ?? "")}|${Number(o.amount ?? NaN)}`;
};

/** Whether publishing `body` on this plan can move existing subscribers; refuses unless it is sure it cannot. Pure. */
export function propagationSafety(plan: PlanDetail | null | undefined, body: { propagation?: string; prices: unknown[] }): { ok: true } | { ok: false; reason: string } {
	if (!plan || !("defaultPropagation" in plan)) {
		return { ok: false, reason: "Base316 did not say the plan's defaultPropagation, so it cannot be confirmed that subscribers stay on their version (Base316 too old?)" };
	}
	if (!SAFE_PROPAGATIONS.has(String(plan.defaultPropagation))) {
		return { ok: false, reason: `the plan's defaultPropagation is ${String(plan.defaultPropagation)}; set it to GRANDFATHER (PATCH /v1/plans/:id) first` };
	}
	if (!SAFE_PROPAGATIONS.has(String(body.propagation))) return { ok: false, reason: `the version would be published with propagation ${String(body.propagation)}` };
	const published = (plan.versions || []).filter((v) => v.status === "PUBLISHED").sort((a, b) => (b.version ?? 0) - (a.version ?? 0))[0];
	const before = (published?.prices || []).map(priceKey).sort();
	const after = body.prices.map(priceKey).sort();
	if (before.length === after.length && before.every((k, i) => k === after[i])) {
		return { ok: false, reason: "the new price set equals the published one: AUTO would move every subscriber now (a lateral change)" };
	}
	return { ok: true };
}

/** Whether Base316's answer to the publish moved or scheduled nobody. Pure. */
export function propagationOutcome(answer: unknown): { ok: true; policy: string } | { ok: false; reason: string } {
	const p = (answer && typeof answer === "object" ? (answer as Record<string, unknown>).propagation : undefined) as
		| { ok?: unknown; reason?: unknown; result?: { policy?: unknown; migrated?: unknown; scheduled?: unknown } }
		| null
		| undefined;
	if (!p) return { ok: false, reason: "Base316 did not report what the publish did to existing subscribers; check GET /v1/subscriptions/outdated now" };
	if (p.ok !== true) return { ok: false, reason: `Base316's propagation did not run (${String(p.reason ?? "unknown")}); check GET /v1/subscriptions/outdated` };
	const migrated = Number(p.result?.migrated ?? 0);
	const scheduled = Number(p.result?.scheduled ?? 0);
	if (migrated > 0 || scheduled > 0) return { ok: false, reason: `Base316 moved ${migrated} and scheduled ${scheduled} subscription(s) onto the new version` };
	return { ok: true, policy: String(p.result?.policy ?? "") };
}

// ------------------------------------------------- security-first pricing
//
// SHIELD: security-first pricing (OWNER: 2026-11-20). The plans, add-ons,
// plugins and standalone products of plans.ts's "security-first pricing"
// section, as Base316 sees them. `--saas --apply` creates what is missing,
// then publishes a metered version of each paid security plan (the six
// covered types and the Engineering usage meters priced above the included
// amounts). The plans are new, so nobody is on them yet; the version still
// goes out with propagation AUTO and is checked like the legacy ones. The
// legacy plans and add-ons are never created, changed or repriced here; they
// are archived only with --archive-four-pillar.

/** Every security plan: Free, then Team and Business monthly and annual. */
export function securityPlans(): SaasPlan[] {
	const plans: SaasPlan[] = [];
	for (const tier of SAAS_TIER_ORDER) {
		const definition = SECURITY_TIERS[tier];
		const allowances = SECURITY_ALLOWANCES[tier];
		const entitlements: SaasEntitlement[] = [
			...SAAS_ALLOWANCE_KEYS.map((key) => allowanceEntitlement(key, allowances[key])),
			...SECURITY_TIER_MODULES.map((id) => ({ feature: saasModuleFeatureKey(id), enabled: true })),
			...(definition.features.includes("single_sign_on") ? [{ feature: SAAS_SSO_FEATURE_KEY, enabled: true }] : []),
			...(definition.features.includes("red_team") ? [{ feature: SAAS_RED_TEAM_FEATURE_KEY, enabled: true }] : []),
		];
		const intervals: BillingInterval[] = tier === "free" ? ["monthly"] : ["monthly", "annual"];
		for (const interval of intervals) {
			const key = securityPlanKey(tier, interval);
			const read = saasTierOf(key);
			if (read?.tier !== tier || read.catalog !== "security") throw new Error(`The catalog made a key plans.ts cannot read: ${key}`);
			const months = interval === "monthly" ? 1 : SAAS_ANNUAL_MONTHS;
			plans.push({
				key,
				name: `Security ${definition.name}`,
				description: definition.description,
				currency: PRICE_CURRENCY,
				interval: interval === "monthly" ? "MONTH" : "YEAR",
				kind: "base",
				prices: definition.monthlyBase > 0 ? [{ model: "FLAT", amount: money(definition.monthlyBase * months) }] : [],
				entitlements,
				trial: tier === "free" ? null : { days: SAAS_TRIAL_DAYS, fallbackKey: SECURITY_FREE_PLAN_KEY },
				modules: SECURITY_TIER_MODULES,
			});
		}
	}
	return plans;
}

/** The standalone products as plans: per unit, the subscription's quantity is the unit. */
export function standalonePlans(): SaasPlan[] {
	const plans: SaasPlan[] = [];
	for (const product of STANDALONE_ORDER) {
		const definition = STANDALONE_PRODUCTS[product];
		for (const interval of ["monthly", "annual"] as const) {
			const key = standaloneKey(product, interval);
			if (standaloneOf(key)?.product !== product) throw new Error(`The catalog made a key plans.ts cannot read: ${key}`);
			const months = interval === "monthly" ? 1 : SAAS_ANNUAL_MONTHS;
			plans.push({
				key,
				name: definition.name,
				description: definition.description,
				currency: PRICE_CURRENCY,
				interval: interval === "monthly" ? "MONTH" : "YEAR",
				kind: "base",
				prices: [{ model: "PER_UNIT", amount: money(definition.monthlyPerUnit * months) }],
				entitlements: SECURITY_TIER_MODULES.map((id) => ({ feature: saasModuleFeatureKey(id), enabled: true })),
				trial: null,
				modules: SECURITY_TIER_MODULES,
			});
		}
	}
	return plans;
}

const paidSecurityPlanKeys = (interval: BillingInterval) => SAAS_TIER_ORDER.filter((tier) => tier !== "free").map((tier) => securityPlanKey(tier, interval));

/**
 * The security add-ons: one per covered type (Team and Business only: Free is
 * capped), and the plugins (any security plan of the period, Free included on
 * monthly, since Free is monthly).
 */
export function securityAddons(): SaasAddon[] {
	const addons: SaasAddon[] = [];
	for (const addOn of SECURITY_ADD_ON_ORDER) {
		const definition = SAAS_ADD_ONS[addOn];
		for (const interval of ["monthly", "annual"] as const) {
			const key = saasAddOnKey(addOn, interval);
			if (saasAddOnOf(key)?.addOn !== addOn) throw new Error(`The catalog made a key plans.ts cannot read: ${key}`);
			const months = interval === "monthly" ? 1 : SAAS_ANNUAL_MONTHS;
			addons.push({
				key,
				name: definition.name,
				description: `Adds 1 to the ${ALLOWANCE_FEATURE_TEXT[definition.allowance].name.toLowerCase()} your plan covers, per unit. For Security Team and Business.`,
				kind: "RECURRING",
				model: "PER_UNIT",
				currency: PRICE_CURRENCY,
				amount: money(definition.monthlyPerUnit * months),
				interval: interval === "monthly" ? "MONTH" : "YEAR",
				intervalCount: 1,
				selfServe: true,
				planKeys: paidSecurityPlanKeys(interval),
				entitlements: [allowanceEntitlement(definition.allowance, definition.unitAmount, true)],
			});
		}
	}
	for (const addOn of PLUGIN_ORDER) {
		const definition = SAAS_MODULE_ADD_ONS[addOn];
		for (const interval of ["monthly", "annual"] as const) {
			const key = saasAddOnKey(addOn, interval);
			if (saasModuleAddOnOf(key)?.addOn !== addOn) throw new Error(`The catalog made a key plans.ts cannot read: ${key}`);
			const months = interval === "monthly" ? 1 : SAAS_ANNUAL_MONTHS;
			addons.push({
				key,
				name: definition.name,
				description: `${definition.description} A plugin for any Shield360 Security plan.`,
				kind: "RECURRING",
				model: "FLAT",
				currency: PRICE_CURRENCY,
				amount: money(definition.monthly * months),
				interval: interval === "monthly" ? "MONTH" : "YEAR",
				intervalCount: 1,
				selfServe: true,
				planKeys: interval === "monthly" ? [SECURITY_FREE_PLAN_KEY, ...paidSecurityPlanKeys(interval)] : paidSecurityPlanKeys(interval),
				entitlements: definition.modules.map((id) => ({ feature: saasModuleFeatureKey(id), enabled: true })),
			});
		}
	}
	return addons;
}

/** The plan keys that get a metered version: Security Team and Business, monthly and annual. */
export const SECURITY_VERSION_PLAN_KEYS: readonly string[] = Object.freeze([...paidSecurityPlanKeys("monthly"), ...paidSecurityPlanKeys("annual")]);

/** The METERED features a security version prices (one per meter). */
export const SECURITY_METERED_FEATURE_KEYS: readonly string[] = Object.freeze(SECURITY_METER_ORDER.map((id) => SAAS_METERS[id].feature));

/** A meter's price per unit on a catalog's version: a counted unit (MAX) is a year's price on annual. */
export function meteredUnitPriceFor(id: SaasMeterId, annual: boolean, catalog: SaasCatalog): string {
	const unit = meterUnitPriceFor(id, catalog);
	if (!annual || SAAS_METERS[id].aggregation === "SUM") return unit;
	return money(Number(unit) * SAAS_ANNUAL_MONTHS);
}

/**
 * What Base316's POST /v1/plans/:id/versions takes for a security plan's
 * metered version, given the feature ids and the security Free's published version.
 */
export function securityVersionBody(planKey: string, featureIds: Record<string, string>, freeVersionId: string | null) {
	const plan = securityPlans().find((p) => p.key === planKey);
	const read = saasTierOf(planKey);
	if (!plan || !read || read.catalog !== "security" || read.tier === "free") throw new Error(`${planKey} does not get a metered version`);
	return meteredVersion(plan, SECURITY_ALLOWANCES[read.tier], SECURITY_METER_ORDER, "security", featureIds, freeVersionId);
}

function meteredVersion(
	plan: SaasPlan,
	allowances: Readonly<SaasAllowances>,
	order: readonly SaasMeterId[],
	catalog: SaasCatalog,
	featureIds: Record<string, string>,
	freeVersionId: string | null
) {
	const annual = plan.interval === "YEAR";
	const meteredKeys = order.map((id) => SAAS_METERS[id].feature);
	const entitlements: (SaasEntitlement | { feature: string; limit: number | null; resetInterval: "MONTH" | "YEAR" })[] = [
		...plan.entitlements.filter((e) => !meteredKeys.includes(e.feature)),
		...order.map((id) => ({
			feature: SAAS_METERS[id].feature,
			limit: meteredIncluded(id, allowances[SAAS_METERS[id].allowance], annual),
			resetInterval: annual ? ("YEAR" as const) : ("MONTH" as const),
		})),
	];
	const missing = entitlements.map((e) => e.feature).filter((key) => !featureIds[key]);
	if (missing.length) throw new Error(`No Base316 feature for ${missing.join(", ")}`);
	if (plan.trial && !freeVersionId) throw new Error(`${plan.key}: the Free plan must exist before a trial can fall back to it`);
	return {
		currency: plan.currency,
		interval: plan.interval,
		intervalCount: 1,
		prices: [...plan.prices, ...order.map((id) => ({ model: "PER_UNIT" as const, featureId: featureIds[SAAS_METERS[id].feature], amount: meteredUnitPriceFor(id, annual, catalog) }))],
		entitlements: entitlements.map(({ feature, ...rest }) => ({ featureId: featureIds[feature], ...rest })),
		...(plan.trial ? { trialDays: plan.trial.days, trialEndAction: "DOWNGRADE" as const, trialDowngradePlanVersionId: freeVersionId } : {}),
		// Never MIGRATE_NOW: existing subscribers keep the version they bought.
		propagation: "AUTO" as const,
		publish: true,
	};
}

/**
 * SHIELD: security-first pricing — the legacy SaaS plans (2026-10-29 tiers,
 * metered by the four-pillar versions): grandfathered, archived only by
 * `--saas --apply --archive-four-pillar`, never deleted, so a subscription to
 * one keeps resolving (plans.ts still reads the keys).
 */
export const LEGACY_SAAS_PLAN_KEYS: readonly string[] = Object.freeze(
	SAAS_TIER_ORDER.flatMap((tier: SaasTier) => (tier === "free" ? [saasPlanKey(tier, "monthly")] : [saasPlanKey(tier, "monthly"), saasPlanKey(tier, "annual")]))
);

/** SHIELD: security-first pricing — the legacy add-ons (quantity and four-pillar): archived with the legacy plans, never repriced. */
export const LEGACY_FOUR_PILLAR_ADD_ON_KEYS: readonly string[] = Object.freeze([
	...SAAS_ADD_ON_ORDER.flatMap((addOn) => [saasAddOnKey(addOn, "monthly"), saasAddOnKey(addOn, "annual")]),
	...SAAS_PILLAR_ADD_ON_ORDER.flatMap((addOn) => [saasAddOnKey(addOn, "monthly"), saasAddOnKey(addOn, "annual")]),
]);

/** SHIELD: security-first pricing — the marketplace Edge meters (SUM, the hourly events Edge's marketplace metering sends). */
export function marketplaceMeters(): SaasMeter[] {
	return Object.values(EDGE_MARKETPLACE_METERS).map((m) => ({
		key: m.meterKey,
		name: m.featureName,
		unit: m.unit,
		eventName: m.event,
		aggregation: "SUM" as const,
		valueProperty: "value" as const,
		description: `Shield360 reports each closed UTC hour's ${m.unit} for marketplace Edge installs once (a delta).`,
	}));
}

/** Their METERED features. */
export function marketplaceFeatures(): SaasFeature[] {
	return Object.values(EDGE_MARKETPLACE_METERS).map((m) => ({ key: m.feature, name: m.featureName, description: "Marketplace Edge Firewall usage.", type: "METERED" as const, meter: m.meterKey }));
}

/** The hourly marketplace Edge Firewall plan: no base fee; its metered version prices the hours. */
export function marketplacePlan(): SaasPlan {
	return {
		key: EDGE_MARKETPLACE_PLAN_KEY,
		name: "Edge Firewall (marketplace, hourly)",
		description: `${STANDALONE_PRODUCTS.edge_firewall.description.replace(" Priced per Edge instance.", "")} Billed by the instance-hour through your cloud marketplace.`,
		currency: PRICE_CURRENCY,
		interval: "MONTH",
		kind: "base",
		prices: [],
		entitlements: SECURITY_TIER_MODULES.map((id) => ({ feature: saasModuleFeatureKey(id), enabled: true })),
		trial: null,
		modules: SECURITY_TIER_MODULES,
	};
}

/** Its metered version: instance-hours at EDGE_MARKETPLACE_HOURLY_USD, GB proxied recorded at no charge. */
export function marketplaceVersionBody(featureIds: Record<string, string>) {
	const plan = marketplacePlan();
	const { instanceHours, gbProxied } = EDGE_MARKETPLACE_METERS;
	const missing = [...plan.entitlements.map((e) => e.feature), instanceHours.feature, gbProxied.feature].filter((key) => !featureIds[key]);
	if (missing.length) throw new Error(`No Base316 feature for ${missing.join(", ")}`);
	return {
		currency: plan.currency,
		interval: plan.interval,
		intervalCount: 1,
		prices: [{ model: "PER_UNIT" as const, featureId: featureIds[instanceHours.feature], amount: money(EDGE_MARKETPLACE_HOURLY_USD) }],
		entitlements: [
			...plan.entitlements.map(({ feature, ...rest }) => ({ featureId: featureIds[feature], ...rest })),
			{ featureId: featureIds[instanceHours.feature], limit: null, resetInterval: "MONTH" as const },
			{ featureId: featureIds[gbProxied.feature], limit: null, resetInterval: "MONTH" as const },
		],
		propagation: "AUTO" as const,
		publish: true,
	};
}

/** Every security key the catalog creates, for the tests and the dry run. */
export const securityCatalogKeys = () => [...securityPlans(), ...standalonePlans(), marketplacePlan()].map((p) => p.key).concat(securityAddons().map((a) => a.key));

/** Whether a module add-on key belongs to the security catalog (a plugin). */
export const isPluginKey = (key: string) => PLUGIN_ORDER.some((addOn) => key === saasAddOnKey(addOn, "monthly") || key === saasAddOnKey(addOn, "annual"));
