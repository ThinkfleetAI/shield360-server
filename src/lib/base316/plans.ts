// What the hosted SaaS sells: three plans, what each includes, and its limits.
//
// Cloud only. A self-hosted build has no plans — the community registry in
// `@/features` stays empty on purpose, and a test holds it to that — so this
// lives with the rest of the Base316 code, which a self-hosted deployment
// never loads.
//
//   personal    free, one person, one project, a few devices
//   team        self-serve, monitored people bought through Base316's checkout
//   enterprise  sales-led, limits set by contract (limitOverrides)
//
// OWNER: every number and every feature placement below is a commercial
// decision, gathered here so it can be tuned in one place. Nothing else in
// the code hard-codes a limit.

import { MODULE_BUNDLES, MODULE_IDS, isModuleId, withImpliedModules, type ModuleId, type ModuleOrCore } from "@/lib/modules/catalog";

export type PlanKey = "personal" | "team" | "enterprise";

/** Ascending, so "does this plan reach that feature" is a comparison. */
export const PLAN_ORDER: PlanKey[] = ["personal", "team", "enterprise"];

export const isPlanKey = (value: unknown): value is PlanKey =>
	typeof value === "string" && (PLAN_ORDER as string[]).includes(value);

/**
 * What a check does when the plan cannot be known (no local record and
 * Base316 unreachable). Features that expose data fail closed, so an outage
 * never reveals what a plan would hide; everything else fails open, so an
 * outage never takes away protection or locks a paying customer out.
 */
export type WhenUnknown = "allow" | "deny";

export type SoldFeature = {
	id: string;
	name: string;
	plan: PlanKey;
	description: string;
	whenUnknown: WhenUnknown;
	/**
	 * SHIELD: product modules — the module the feature is part of. A feature
	 * is included when the organisation holds its module (core: always) and
	 * its plan reaches the feature's tier.
	 */
	module: ModuleOrCore;
	/**
	 * SHIELD: product modules — part of the module's read-only discovery view
	 * (DISCOVERY_MODULES), so an organisation that only discovers the module
	 * has it too.
	 */
	discovery?: boolean;
	/**
	 * App routes the feature lives under, for sidebar locks. Set only where the
	 * server enforces the feature too (entitled()); a lock the server does not
	 * back would be decoration.
	 */
	routePrefixes?: string[];
	/**
	 * SHIELD: security-first pricing — sold only on the security plans: the
	 * legacy plans never gated it, so it is not refused there (planIncludes
	 * answers null).
	 */
	securityOnly?: boolean;
};

export const SOLD_FEATURES: SoldFeature[] = [
	// Free, deliberately: finding the shadow AI is the argument for buying the
	// rest, and charging to see it charges admission to our own pitch.
	{
		id: "shadow_ai_discovery",
		module: "security",
		discovery: true,
		name: "Shadow AI discovery",
		plan: "personal",
		description: "Which AI tools are in use, on whose machines.",
		whenUnknown: "allow",
	},
	{
		id: "spend_visibility",
		module: "finance",
		name: "Spend visibility",
		plan: "personal",
		description: "What AI is costing, in total.",
		whenUnknown: "allow",
	},
	// SHIELD: free app protection (SaaS) — WAF and runtime protection (RASP) for
	// the plan's production apps (Free: one), the Cloudflare-style free tool.
	// It runs on the customer's servers, so what it costs Shield360 is storing
	// its events: kept for the plan's retention and under
	// protectionEventsPerMonth (SAAS_ALLOWANCES). Opened through the module
	// system's shared routes (lib/modules/routes.ts SHARED_API_ROUTES), which an
	// organisation holding Observability reaches without Security — so the
	// feature's module is Observability. With Security, the full module applies
	// and nothing here narrows it.
	{
		id: "app_protection",
		module: "observability",
		name: "App protection",
		plan: "personal",
		description: "WAF and runtime protection (RASP) for one app, managed and monitored in the console.",
		// Protective: an outage must not take an app's protection screens away.
		whenUnknown: "allow",
	},

	// Team: whose spend is this, and what reached which model.
	{
		id: "spend_attribution",
		module: "finance",
		name: "Spend attribution",
		plan: "team",
		description: "Cost broken down by person, team and project.",
		whenUnknown: "allow",
	},
	{
		id: "data_protection",
		module: "security",
		name: "Data protection reporting",
		plan: "team",
		description: "What sensitive data reached which model, and what was stopped.",
		whenUnknown: "allow",
	},
	{
		id: "audit_log",
		module: "core",
		name: "Audit log",
		plan: "team",
		description: "An append-only record of who did what.",
		whenUnknown: "allow",
	},
	{
		id: "agent_gateway",
		module: "security",
		name: "Agent gateway",
		plan: "team",
		description: "Which tools an agent may reach, and a record of every call.",
		// Protective: an outage must not switch the gateway's controls off.
		whenUnknown: "allow",
	},

	// Enterprise: what an auditor, a regulator or an IT department asks for.
	{
		id: "single_sign_on",
		module: "core",
		name: "Single sign-on",
		plan: "enterprise",
		description: "Sign in through your own identity provider.",
		// Refusing on an outage would lock people out of their own account.
		whenUnknown: "allow",
		// SHIELD: Settings by subscription — Settings → Security, and its
		// /api/organisation/sso and /api/organisation/scim/tokens routes
		// (withRouteAccess `feature`). Signing in through SSO already set up,
		// and SCIM provisioning from the identity provider, are never refused.
		routePrefixes: ["/organisation/security"],
	},
	// SHIELD: Settings by subscription — Enterprise contracts only on the
	// hosted SaaS. A self-hosted deployment registers no plan provider, so
	// both stay wherever a licence is.
	{
		id: "usage_true_up",
		module: "core",
		name: "Usage true-up",
		plan: "enterprise",
		description: "The numbers behind the quarterly true-up of a contract.",
		whenUnknown: "allow",
		routePrefixes: ["/settings/true-up"],
	},
	{
		id: "managed_service",
		module: "core",
		name: "Managed service",
		plan: "enterprise",
		description: "Let a monitoring provider's named staff into the organization, for a time.",
		whenUnknown: "allow",
		routePrefixes: ["/settings/managed-service"],
	},
	{
		id: "legal_hold",
		module: "compliance",
		name: "Legal hold",
		plan: "enterprise",
		description: "Preserve records against deletion for a matter.",
		// Protective: preserving records must keep working through an outage.
		whenUnknown: "allow",
		routePrefixes: ["/compliance/legal-holds"],
	},
	// SHIELD: change control — four-eyes approval and change freezes for policy changes.
	{
		id: "policy_change_control",
		module: "core",
		name: "Policy change approval",
		plan: "enterprise",
		description: "A second person approves policy and detection-rule changes; change freezes.",
		// Protective: an outage must not stop an organisation turning approval on.
		whenUnknown: "allow",
	},
	{
		id: "sensitive_value_reveal",
		module: "security",
		name: "Reveal sensitive values",
		plan: "enterprise",
		description: "See the full matched value, with every reveal audited.",
		// Exposes raw sensitive data: never unlocked by an outage.
		whenUnknown: "deny",
	},
	// SHIELD: sensitive-value reveal — card numbers sold apart from personal data.
	// SHIELD: security-first pricing (OWNER 2026-11-20) — red team is Business
	// and up (SECURITY_TIERS.business.features). Not gated on legacy plans.
	{
		id: "red_team",
		module: "security",
		name: "Red team",
		plan: "enterprise",
		description: "Safe, scoped attack runs against your own apps, with fixes for what got through.",
		whenUnknown: "allow",
		securityOnly: true,
		routePrefixes: ["/security/red-team"],
	},
	{
		id: "secret_value_reveal",
		module: "security",
		name: "Reveal card numbers",
		plan: "enterprise",
		description: "Keep full payment card numbers and reveal them, with every reveal audited.",
		whenUnknown: "deny",
	},
];

export const FEATURE_IDS = Object.freeze(
	Object.fromEntries(SOLD_FEATURES.map((f) => [f.id, f.id]))
) as Readonly<Record<string, string>>;

export const soldFeature = (id: string) => SOLD_FEATURES.find((f) => f.id === id);

/** The features a plan includes: its own, and everything below it. */
export function featuresInPlan(plan: PlanKey): SoldFeature[] {
	const reach = PLAN_ORDER.indexOf(plan);
	return SOLD_FEATURES.filter((feature) => PLAN_ORDER.indexOf(feature.plan) <= reach);
}

export function planIncludes(plan: PlanKey, featureId: string, saasTier?: SaasTier | null, catalog?: SaasCatalog | null): boolean | null {
	const feature = soldFeature(featureId);
	// A feature the catalogue does not sell is not ours to refuse.
	if (!feature) return null;
	// SHIELD: security-first pricing — a feature only the security plans sell is never refused on the legacy ones.
	if (feature.securityOnly && catalog !== "security") return null;
	// SHIELD: security-first pricing — no subscription on the security catalog is its Free.
	const tier = saasTier ?? (catalog === "security" && plan === "personal" ? "free" : null);
	// SHIELD: plans (SaaS) — a tier can grant a feature above its plan (Business: SSO).
	if (tier && tiersOfCatalog(catalog)[tier].features.includes(featureId)) return true;
	return PLAN_ORDER.indexOf(feature.plan) <= PLAN_ORDER.indexOf(plan);
}

// ------------------------------------------------------------------ limits

/** What can be counted and capped. Null means unlimited. */
export type PlanLimits = {
	/**
	 * Dashboard member seats: members plus outstanding invitations.
	 *
	 * SHIELD: plans — not what a customer buys. The subscription quantity is
	 * monitored people (whose AI use is monitored, counted per module in
	 * lib/modules/seats.ts); people who only view the dashboards are free.
	 * Personal is one person; a paid plan's cap is only an abuse guard
	 * (MEMBER_GUARD), never the quantity.
	 */
	seats: number | null;
	projects: number | null;
	/** Enrolled machines, browsers and proxies that are not revoked. */
	devices: number | null;
	/**
	 * Rex (the AI assistant) messages per calendar month (UTC) on Shield360's
	 * own model. SHIELD: hosted fair use — enforced (lib/base316/fair-use.ts);
	 * a message on the organisation's own provider key is not counted.
	 */
	aiAssistantMessagesPerMonth: number | null;
	/**
	 * SHIELD: hosted fair use — tokens per calendar month the AI analyst and
	 * Rex may spend on Shield360's own model (the platform gateway). It is
	 * the analyst's limit there: the organisation's own analyst caps are off
	 * unless an administrator sets them, and then the lower applies.
	 * Usage on the organisation's own provider key is not counted.
	 */
	platformAiTokensPerMonth: number | null;
	/**
	 * SHIELD: hosted fair use — application telemetry spans per calendar month
	 * stored on Shield360's ClickHouse. Alerts at 90% and 100%; ingest is
	 * refused only above TELEMETRY_FAIR_USE.hardCeilingPercent of it.
	 */
	telemetrySpansPerMonth: number | null;
	/**
	 * SHIELD: plans (SaaS base + add-ons) — production applications (services
	 * with AI spans in production in the month, lib/usage/apps.ts). The apps
	 * meter warns at 90% and 100%; past it, a new production app's AI spans
	 * are refused at ingest (lib/base316/app-limits.ts).
	 */
	productionApps: number | null;
	/** SHIELD: plans (SaaS) — application log volume per month, in GB. Recorded and shown; not metered yet. */
	logGbPerMonth: number | null;
	/** SHIELD: plans (SaaS) — days telemetry is kept. Enforced on the trace and log tables for organizations created since the cutoff (lib/base316/plan-retention.ts); older organizations keep their own setting. */
	retentionDays: number | null;
	/** SHIELD: uptime monitoring — HTTP(S) monitors per organisation. Enforced when a monitor is added (lib/uptime/store.ts). */
	uptimeMonitors: number | null;
	/**
	 * SHIELD: free app protection — WAF and RASP events stored per calendar
	 * month (UTC) for an organisation on the free tool (Observability without
	 * Security). Past it, events stop being stored; protection never stops
	 * (lib/base316/app-protection.ts). Not applied with the Security module.
	 */
	protectionEventsPerMonth: number | null;
	/**
	 * SHIELD: Shield360 Bot Check — sites (site keys) per organisation, across
	 * its environments. Enforced when a site is added (lib/base316/bot-check.ts).
	 */
	botCheckSites: number | null;
	/**
	 * SHIELD: Shield360 Bot Check — siteverify calls with a site's secret per
	 * calendar month (UTC), across the organization's sites. Alerts at 90% and
	 * 100%; siteverify answers 429 only above BOT_CHECK_FAIR_USE.hardCeilingPercent.
	 */
	botCheckVerificationsPerMonth: number | null;
	/**
	 * SHIELD: four-pillar billing — metric data points (samples) per calendar
	 * month (UTC). Free: a hard cap at ingest (lib/billing/plan-caps.ts); paid
	 * tiers are never capped, usage above it is billed (metered in Base316).
	 */
	metricSamplesPerMonth: number | null;
	/**
	 * SHIELD: security-first pricing (OWNER 2026-11-20) — the covered types
	 * the Security core sells beside protected apps (productionApps) and
	 * computers (devices): servers or nodes with the host agent, monitored
	 * mailboxes, Edge instances and AI agents (agent identities). Free caps
	 * them when one more is added (lib/base316/limits.ts); paid tiers are never
	 * capped, the overage is billed. Null: unlimited (the legacy plans).
	 */
	hosts: number | null;
	mailboxes: number | null;
	edgeInstances: number | null;
	aiAgents: number | null;
};

export type LimitKey = keyof PlanLimits;

// ------------------------------------------------------- SaaS allowances
//
// SHIELD: plans (SaaS base + add-ons, OWNER: 2026-10-29 "Draft A"). What each
// hosted base tier includes. Base316 is the source of truth: these are the
// seed the catalogue sync creates from (catalogue.ts saasPlans) and the
// fallback when Base316's entitlements cannot be read. An organisation's
// stored effective limits (organisation_plans.effective_limits, read from
// Base316 by plan-record.ts) win over them.

export type SaasTier = "free" | "team" | "business";
export const SAAS_TIER_ORDER: readonly SaasTier[] = Object.freeze(["free", "team", "business"] as SaasTier[]);

/** The quantities a SaaS tier includes and add-ons raise. Null: unlimited. */
export type SaasAllowanceKey =
	| "productionApps"
	| "computers"
	| "telemetrySpansPerMonth"
	| "logGbPerMonth"
	| "retentionDays"
	| "uptimeMonitors"
	| "platformAiTokensPerMonth"
	| "protectionEventsPerMonth"
	| "botCheckSites"
	| "botCheckVerificationsPerMonth"
	| "metricSamplesPerMonth"
	// SHIELD: security-first pricing — the covered types added 2026-11-20.
	| "hosts"
	| "mailboxes"
	| "edgeInstances"
	| "aiAgents";
export type SaasAllowances = Record<SaasAllowanceKey, number | null>;
export const SAAS_ALLOWANCE_KEYS: readonly SaasAllowanceKey[] = Object.freeze([
	"productionApps",
	"computers",
	"telemetrySpansPerMonth",
	"logGbPerMonth",
	"retentionDays",
	// SHIELD: uptime monitoring.
	"uptimeMonitors",
	// SHIELD: hosted fair use — AI features tokens (OWNER 2026-11-03: Business 50M).
	"platformAiTokensPerMonth",
	// SHIELD: free app protection — WAF and RASP events stored a month.
	"protectionEventsPerMonth",
	// SHIELD: Shield360 Bot Check — sites and siteverify calls a month.
	"botCheckSites",
	"botCheckVerificationsPerMonth",
	// SHIELD: four-pillar billing — metric data points (samples) a month.
	"metricSamplesPerMonth",
	// SHIELD: security-first pricing — the covered types added 2026-11-20.
	"hosts",
	"mailboxes",
	"edgeInstances",
	"aiAgents",
] as SaasAllowanceKey[]);

/**
 * SHIELD: security-first pricing — the allowances the legacy SaaS plans
 * (saas_free, saas_team_*, saas_business_*) carry as Base316 entitlements:
 * everything before the covered types were added. Their catalog entries keep
 * exactly these, so nothing about a grandfathered plan changes.
 */
export const LEGACY_SAAS_ALLOWANCE_KEYS: readonly SaasAllowanceKey[] = Object.freeze(
	SAAS_ALLOWANCE_KEYS.filter((key) => !["hosts", "mailboxes", "edgeInstances", "aiAgents"].includes(key))
);

/** SHIELD: security-first pricing — legacy plans never sold these, so they are not limited there. */
const UNSOLD_COVERED = Object.freeze({ hosts: null, mailboxes: null, edgeInstances: null, aiAgents: null });

// OWNER: Draft A. Changing these changes only the seed and the fallback; the
// numbers customers get are the Base316 plans' entitlements.
export const SAAS_ALLOWANCES: Readonly<Record<SaasTier, Readonly<SaasAllowances>>> = Object.freeze({
	// SHIELD: uptime monitoring — monitors: Free 1, Team 10, Business 50 (OWNER: defaults, tune in Base316).
	// SHIELD: free app protection — protectionEventsPerMonth: WAF and RASP events
	// stored a month while the organisation uses the free tool (no Security
	// module; with Security they are not capped). OWNER: tune. Free 100,000 is
	// a busy app's attacks and blocks (RASP reports are already grouped, with a
	// count) for a few hundred KB a day; Team and Business scale with their
	// telemetry. Protection keeps running past it; only storing stops.
	free: Object.freeze({ productionApps: 1, computers: 1, telemetrySpansPerMonth: 100_000, logGbPerMonth: 1, retentionDays: 7, uptimeMonitors: 1, platformAiTokensPerMonth: 1_000_000, protectionEventsPerMonth: 100_000, botCheckSites: 10, botCheckVerificationsPerMonth: 1_000_000, metricSamplesPerMonth: 10_000_000, ...UNSOLD_COVERED }),
	team: Object.freeze({ productionApps: 3, computers: 5, telemetrySpansPerMonth: 1_000_000, logGbPerMonth: 10, retentionDays: 30, uptimeMonitors: 10, platformAiTokensPerMonth: 20_000_000, protectionEventsPerMonth: 1_000_000, botCheckSites: 25, botCheckVerificationsPerMonth: 10_000_000, metricSamplesPerMonth: 100_000_000, ...UNSOLD_COVERED }),
	// SHIELD: Shield360 Bot Check — botCheckSites / botCheckVerificationsPerMonth
	// (OWNER 2026-11-08: Free 10 sites and 1M checks a month; Team and Business
	// scale with them). Tune in Base316. Cloudflare Turnstile's free plan is
	// unlimited checks and 20 widgets; these keep free use from running up cost.
	business: Object.freeze({ productionApps: 10, computers: 25, telemetrySpansPerMonth: 10_000_000, logGbPerMonth: 100, retentionDays: 90, uptimeMonitors: 50, platformAiTokensPerMonth: 50_000_000, protectionEventsPerMonth: 10_000_000, botCheckSites: 100, botCheckVerificationsPerMonth: 100_000_000, metricSamplesPerMonth: 1_000_000_000, ...UNSOLD_COVERED }),
});

type PlanDefinition = {
	name: string;
	selfServe: boolean;
	limits: PlanLimits;
	/** Team: devices allowed per monitored person bought (replaces `limits.devices`). */
	devicesPerSeat?: number;
	/** Team: monitored people assumed when the subscription does not say. */
	defaultSeats?: number;
	/** Base316 catalogue plan keys that mean this plan. */
	base316PlanKeys: string[];
	/**
	 * SHIELD: product modules — the modules a subscription to one of
	 * `base316PlanKeys` includes. A module-specific key (`team_finance`, see
	 * base316KeyTerms) names its own instead.
	 */
	modules: readonly ModuleId[];
	/**
	 * SHIELD: product modules — what `base316PlanKeys` granted before module
	 * SKUs went on sale. A subscription to one of them created before
	 * legacyModulesCutoff() keeps these; one created since gets `modules`.
	 */
	legacyModules?: readonly ModuleId[];
};

// OWNER: tune these.
export const PLANS: Record<PlanKey, PlanDefinition> = {
	personal: {
		name: "Personal",
		selfServe: true,
		limits: {
			seats: 1,
			projects: 1,
			// SHIELD: plans (SaaS) — an organisation with no subscription is on
			// Free: its computers, spans, apps, logs and retention (SAAS_ALLOWANCES).
			devices: SAAS_ALLOWANCES.free.computers,
			aiAssistantMessagesPerMonth: 50,
			// SHIELD: hosted fair use. About $5 of model time at list rates.
			platformAiTokensPerMonth: 1_000_000,
			telemetrySpansPerMonth: SAAS_ALLOWANCES.free.telemetrySpansPerMonth,
			productionApps: SAAS_ALLOWANCES.free.productionApps,
			logGbPerMonth: SAAS_ALLOWANCES.free.logGbPerMonth,
			retentionDays: SAAS_ALLOWANCES.free.retentionDays,
			uptimeMonitors: SAAS_ALLOWANCES.free.uptimeMonitors,
			// SHIELD: free app protection.
			protectionEventsPerMonth: SAAS_ALLOWANCES.free.protectionEventsPerMonth,
			// SHIELD: Shield360 Bot Check.
			botCheckSites: SAAS_ALLOWANCES.free.botCheckSites,
			botCheckVerificationsPerMonth: SAAS_ALLOWANCES.free.botCheckVerificationsPerMonth,
			// SHIELD: four-pillar billing.
			metricSamplesPerMonth: SAAS_ALLOWANCES.free.metricSamplesPerMonth,
			// SHIELD: security-first pricing — not limited on the legacy Free; the
			// security Free sets them (limitsFor, saasCatalog "security").
			...UNSOLD_COVERED,
		},
		base316PlanKeys: ["personal", "free"],
		// Free is the Developer product: one person's coding agents, prompts
		// and cost meter. SHIELD: product modules — prompts and the rest of the
		// app side moved to Observability when Developer was split; Free keeps both.
		modules: ["developer", "observability"],
	},
	team: {
		name: "Team",
		selfServe: true,
		limits: {
			// Replaced by MEMBER_GUARD for the subscription's quantity.
			seats: 5,
			projects: 10,
			devices: null,
			aiAssistantMessagesPerMonth: 2_000,
			// SHIELD: hosted fair use. About $100 of model time at list rates.
			platformAiTokensPerMonth: 20_000_000,
			telemetrySpansPerMonth: 25_000_000,
			// The legacy Team keys sold none of these; a SaaS tier sets them.
			productionApps: null,
			logGbPerMonth: null,
			retentionDays: null,
			uptimeMonitors: null,
			protectionEventsPerMonth: null,
			botCheckSites: null,
			botCheckVerificationsPerMonth: null,
			metricSamplesPerMonth: null,
			...UNSOLD_COVERED,
		},
		devicesPerSeat: 5,
		defaultSeats: 5,
		base316PlanKeys: ["team", "team_monthly", "team_annual"],
		// A plain Team key bought since module SKUs went on sale is the
		// Developer product for a team; the other modules are SKUs or add-ons.
		modules: ["developer"],
		// The keys on sale before modules: everything, so nobody who bought
		// them before the cutoff gets less than they were sold.
		legacyModules: MODULE_IDS,
	},
	enterprise: {
		name: "Enterprise",
		selfServe: false,
		// Unlimited unless the contract says otherwise (limitOverrides).
		limits: {
			seats: null,
			projects: null,
			devices: null,
			aiAssistantMessagesPerMonth: null,
			// SHIELD: hosted fair use — what Shield360 pays for has a default
			// even here; the contract raises it, or sets null for unlimited.
			platformAiTokensPerMonth: 100_000_000,
			telemetrySpansPerMonth: 250_000_000,
			productionApps: null,
			logGbPerMonth: null,
			retentionDays: null,
			uptimeMonitors: null,
			protectionEventsPerMonth: null,
			botCheckSites: null,
			botCheckVerificationsPerMonth: null,
			metricSamplesPerMonth: null,
			...UNSOLD_COVERED,
		},
		base316PlanKeys: ["enterprise"],
		modules: MODULE_IDS,
	},
};

/**
 * The plan a Base316 catalogue key stands for. An unknown key on a live
 * subscription is somebody paying for something: it is treated as Team and
 * logged, rather than as Personal, which would take things away from them.
 */
export function planForBase316Key(key: string | null | undefined): PlanKey {
	const terms = base316KeyTerms(key);
	if (terms.kind === "plan") return terms.plan;
	const normalised = (key || "").trim().toLowerCase();
	if (normalised) console.error(`Base316 plan key "${normalised}" is not in the catalog; treating it as Team.`);
	return "team";
}

// ------------------------------------------------------- product modules
//
// SHIELD: product modules. What a Base316 subscription grants is read from
// its plan key:
//
//   personal, free                       Personal: Developer and Observability
//   team, team_monthly, team_annual      Team: Developer; every module for a
//                                        subscription created before
//                                        legacyModulesCutoff() (sold before
//                                        module SKUs existed)
//   enterprise                           Enterprise: every module
//   <tier>_<sku>[_monthly|_annual]       that tier, with that SKU's modules
//                                        (team_finance, enterprise_governance)
//   addon_<sku>[_monthly|_annual]        an add-on subscription beside the
//                                        plan: adds that SKU's modules
//
// SKUs are the four original modules and the bundles: governance (Compliance
// and Security) and complete (everything). Observability is not sold as a SKU
// of its own yet; a key that grants Developer brings it (modulesForSubscription). OWNER: the keys Base316's catalogue
// carries must match these; base316Catalogue() (catalogue.ts) builds them
// from the list prices below.

export const MODULE_SKUS: Readonly<Record<string, readonly ModuleId[]>> = Object.freeze({
	developer: ["developer"],
	finance: ["finance"],
	compliance: ["compliance"],
	security: ["security"],
	governance: MODULE_BUNDLES.governance,
	complete: MODULE_IDS,
});

export const ADD_ON_KEY_PREFIX = "addon_";

// ------------------------------------------------------- self-serve tiers
//
// SHIELD: plans — what the Billing page sells (OWNER: 2026-10-28). Priced per
// computer: the subscription's quantity is enrolled computers, one device per
// unit. Each tier includes the one before it. Monthly and annual (annual is
// ten months). Every one starts with a 14-day trial that needs no card and
// falls back to Free when no card is added. Enterprise is not sold here: it
// is assigned by hand (key `enterprise`, limits by contract).
//
//   free         1 computer: shadow AI discovery (read-only), total AI cost
//   visibility   $3 per computer: + Finance (Free is Developer already)
//   attribution  $7 per computer: + Security
//   governance   $12 per computer: + Compliance (every module)
//
// Keys: `<tier>_monthly`, `<tier>_annual`, and the `<tier>_v1` keys the first
// Base316 catalogue used, so a subscription to one of those is still read.

export type SelfServeTier = "visibility" | "attribution" | "governance";

export const SELF_SERVE_TIERS: Readonly<
	Record<SelfServeTier, { name: string; description: string; monthlyPerComputer: number; modules: readonly ModuleId[] }>
> = Object.freeze({
	visibility: {
		name: "Visibility",
		description: "See what AI costs, who spent it, and what a subscription already covers.",
		monthlyPerComputer: 3,
		// Free's Developer and Observability, plus Finance: a tier never takes
		// away what the one below has.
		modules: Object.freeze(["developer", "observability", "finance"] as ModuleId[]),
	},
	attribution: {
		name: "Attribution",
		description: "Everything in Visibility, plus shadow AI discovery, provider connections and repository cost scanning.",
		monthlyPerComputer: 7,
		modules: Object.freeze(["developer", "observability", "finance", "security"] as ModuleId[]),
	},
	governance: {
		name: "Governance",
		description: "Everything in Attribution, plus sensitive-data detection, evidence export and legal hold.",
		monthlyPerComputer: 12,
		modules: MODULE_IDS,
	},
});

export const SELF_SERVE_TIER_ORDER: SelfServeTier[] = ["visibility", "attribution", "governance"];

/** The Free plan's Base316 key. */
export const FREE_PLAN_KEY = "free";

/** Days of the no-card trial every paid tier starts with. */
export const SELF_SERVE_TRIAL_DAYS = 14;

/** The tier a Base316 key sells, or null. */
export function selfServeTierOf(key: string | null | undefined): SelfServeTier | null {
	const match = (key || "").trim().toLowerCase().match(/^(visibility|attribution|governance)_(monthly|annual|v1)$/);
	return match ? (match[1] as SelfServeTier) : null;
}

// ------------------------------------------------- SaaS base tiers + add-ons
//
// SHIELD: plans (SaaS base + add-ons, OWNER: 2026-10-29; module add-ons
// "Phase G", OWNER: 2026-11-03). What the Billing page sells on the hosted
// product, replacing the per-computer tiers above (still read, no longer
// offered). A base tier sells the developer and observability tools (Developer
// and Observability) and sets the included quantities; Cost, Security and
// Compliance are module add-ons, picked one by one or as a bundle; quantity
// add-ons raise the quantities. Enterprise stays hand-assigned (key
// `enterprise`, every module).
//
//   saas_free                          $0     Free (no trial, no card)
//   saas_team_monthly | _annual        $49    more of everything; 14-day no-card trial, then Free
//   saas_business_monthly | _annual    $299   more again, + SSO; same trial
//   extra_<add-on>_monthly | _annual   on a paid tier (Team or Business): a
//     Base316 ADDON on the one subscription (Base316 allows one live
//     subscription per customer), never a plan of its own.
//     Module add-ons, on or off (quantity 1, priced flat):
//       cost $49 (Finance), compliance $99, security $149,
//       governance $249 (the Governance bundle: all three)
//     Quantity add-ons, per unit:
//       apps $19 per app, computers $7 per computer,
//       spans $1 per +1M spans a month, logs $5 per +10 GB a month
//
// Annual is ten months. The `saas_` and `extra_` prefixes cannot be read as
// any older key (`<tier>_<sku>`, `addon_<sku>`, `<tier>_monthly`), and
// base316KeyTerms reads them first.
//
// Grandfathered: a saas_team_* or saas_business_* subscription created before
// saasLegacyModulesCutoff() keeps the modules its tier granted before module
// add-ons (SAAS_LEGACY_TIER_MODULES: Team + Finance; Business + Finance,
// Security and Compliance).

export const SAAS_PLAN_PREFIX = "saas_";
export const SAAS_ADD_ON_PREFIX = "extra_";
export const SAAS_FREE_PLAN_KEY = "saas_free";
/** Months an annual term costs. */
export const SAAS_ANNUAL_MONTHS = 10;

/**
 * OWNER: the modules each SaaS tier grants — the one place to change it.
 * Every tier is the developer and observability tools; Cost, Security and
 * Compliance are module add-ons (SAAS_MODULE_ADD_ONS). A module id the
 * catalog does not have is dropped (isModuleId).
 */
const tierModules = (ids: string[]): readonly ModuleId[] => Object.freeze(MODULE_IDS.filter((id) => ids.includes(id)));
export const SAAS_TIER_MODULES: Readonly<Record<SaasTier, readonly ModuleId[]>> = Object.freeze({
	free: tierModules(["observability", "developer"]),
	team: tierModules(["observability", "developer"]),
	business: tierModules(["observability", "developer"]),
});

/**
 * What each tier granted before module add-ons (2026-10-29 to the cutoff). A
 * saas_team_* or saas_business_* subscription created before
 * saasLegacyModulesCutoff() keeps these: nobody who bought a tier gets less
 * than they were sold.
 */
export const SAAS_LEGACY_TIER_MODULES: Readonly<Record<SaasTier, readonly ModuleId[]>> = Object.freeze({
	free: tierModules(["observability", "developer"]),
	team: tierModules(["observability", "developer", "finance"]),
	business: tierModules(["observability", "developer", "finance", "security", "compliance"]),
});

export const SAAS_TIERS: Readonly<
	Record<
		SaasTier,
		{
			name: string;
			description: string;
			/** Base price per month, USD. */
			monthlyBase: number;
			/** The plan its limits and sold features follow. */
			plan: PlanKey;
			/**
			 * Sold features (SOLD_FEATURES ids) the tier grants above what its
			 * `plan` reaches: Business is plan Team plus single sign-on.
			 */
			features: readonly string[];
		}
	>
> = Object.freeze({
	free: {
		name: "Free",
		description: "One production app and one computer: telemetry, logs and the AI in use, plus the free tools: Bot Check, and WAF & RASP for one app.",
		monthlyBase: 0,
		plan: "personal",
		features: [],
	},
	team: {
		name: "Team",
		description: "For a team shipping AI apps: everything in Free, with more apps, computers, telemetry and retention.",
		monthlyBase: 49,
		plan: "team",
		features: [],
	},
	business: {
		name: "Business",
		description: "Everything in Team at larger allowances, plus single sign-on.",
		monthlyBase: 299,
		plan: "team",
		// OWNER: SSO on Business and Enterprise (2026-10-29).
		features: ["single_sign_on"],
	},
});

/** Days of the no-card trial a paid SaaS tier starts with; it falls back to Free. */
export const SAAS_TRIAL_DAYS = 14;

// ------------------------------------------------- security-first pricing
//
// SHIELD: security-first pricing (OWNER: 2026-11-20). Shield360 Security is
// the core platform everyone buys; it supersedes the four-pillar prices of
// 2026-11-18. New plan keys, so a grandfathered subscription keeps resolving
// to exactly what it bought (SaasCatalog "legacy"):
//
//   security_free                          $0    hard caps, no card
//   security_team_monthly | _annual        $199  14-day no-card trial, then Free
//   security_business_monthly | _annual    $499  + single sign-on and red team
//
//   Covered            Free        Team   Business  Extra (add-on or overage)
//   protected apps     1           3      10        $19 / app
//   computers          3           25     100       $5 / computer
//   servers (hosts)    1           5      20        $9 / host
//   mailboxes          0           25     100       $2 / mailbox
//   Edge instances     community   1      3         $99 / instance
//   AI agents          2           10     50        $4 / agent
//
// Every tier has the Security module (AI Defense, rules, investigations,
// honeypots, security logs and traces). Plugins add the other workspaces
// (PLUGIN_ORDER): Engineering $49 + usage, Finance $49, Compliance & Risk
// $199 (it reuses the computers Security counts), all three $237.60.
// Standalone products (marketplaces): Edge Firewall $99 per instance and
// Email Security $2 per mailbox (STANDALONE_PRODUCTS). Enterprise stays
// hand-assigned. Annual is SAAS_ANNUAL_MONTHS (ten) months, like every other
// annual price; usage allowances on annual are the month's × 12.
//
// The legacy keys (saas_*, extra_apps|computers|spans|logs, the four-pillar
// extra_engineering|security|cost|compliance_risk|bundle_all) are no longer
// sold and are archived in Base316 only when the owner says so, never deleted.

/** Which generation of the SaaS catalog a plan key belongs to. */
export type SaasCatalog = "legacy" | "security";

export const SECURITY_PLAN_PREFIX = "security_";
export const SECURITY_FREE_PLAN_KEY = "security_free";

export function securityPlanKey(tier: SaasTier, interval: BillingInterval): string {
	return tier === "free" ? SECURITY_FREE_PLAN_KEY : `${SECURITY_PLAN_PREFIX}${tier}_${interval}`;
}

/** The covered types the Security core counts. */
export type CoveredType = "protectedApps" | "computers" | "hosts" | "mailboxes" | "edgeInstances" | "aiAgents";
export const COVERED_TYPE_ORDER: readonly CoveredType[] = Object.freeze(["protectedApps", "computers", "hosts", "mailboxes", "edgeInstances", "aiAgents"] as CoveredType[]);

/** Each covered type's allowance, plan limit, add-on and meter. */
export const COVERED_TYPES: Readonly<Record<CoveredType, { allowance: SaasAllowanceKey; limit: LimitKey; addOn: SaasAddOn; meter: SaasMeterId; monthlyPerUnit: number }>> = Object.freeze({
	protectedApps: { allowance: "productionApps", limit: "productionApps", addOn: "sec_apps", meter: "protectedApps", monthlyPerUnit: 19 },
	computers: { allowance: "computers", limit: "devices", addOn: "sec_computers", meter: "computers", monthlyPerUnit: 5 },
	hosts: { allowance: "hosts", limit: "hosts", addOn: "sec_hosts", meter: "hosts", monthlyPerUnit: 9 },
	mailboxes: { allowance: "mailboxes", limit: "mailboxes", addOn: "sec_mailboxes", meter: "mailboxes", monthlyPerUnit: 2 },
	edgeInstances: { allowance: "edgeInstances", limit: "edgeInstances", addOn: "sec_edge", meter: "edgeInstances", monthlyPerUnit: 99 },
	aiAgents: { allowance: "aiAgents", limit: "aiAgents", addOn: "sec_agents", meter: "aiAgents", monthlyPerUnit: 4 },
});

/**
 * Free runs Edge Community, which is not counted or billed: its included
 * count is 0 only so Free shows no commercial Edge instance. Edge instances
 * are never capped (lib/base316/limits.ts has no Edge resource).
 */
export const FREE_EDGE_IS_COMMUNITY = true;

export const SECURITY_TIERS: Readonly<
	Record<
		SaasTier,
		{
			name: string;
			description: string;
			/** Base price per month, USD. */
			monthlyBase: number;
			plan: PlanKey;
			/** Sold features the tier grants above what its plan reaches. */
			features: readonly string[];
			covered: Readonly<Record<CoveredType, number>>;
		}
	>
> = Object.freeze({
	free: {
		name: "Free",
		description: "Shield360 Security for one app, three computers, one server and two AI agents. Edge Community included.",
		monthlyBase: 0,
		plan: "personal",
		// The Security core on every tier: the agent gateway and data protection reporting included.
		features: ["agent_gateway", "data_protection"],
		covered: { protectedApps: 1, computers: 3, hosts: 1, mailboxes: 0, edgeInstances: 0, aiAgents: 2 },
	},
	team: {
		name: "Team",
		description: "Shield360 Security for a growing team: more apps, computers, servers, mailboxes and AI agents, and one Edge instance.",
		monthlyBase: 199,
		plan: "team",
		features: ["agent_gateway", "data_protection"],
		covered: { protectedApps: 3, computers: 25, hosts: 5, mailboxes: 25, edgeInstances: 1, aiAgents: 10 },
	},
	business: {
		name: "Business",
		description: "Everything in Team at larger allowances, plus single sign-on and red team.",
		monthlyBase: 499,
		plan: "team",
		features: ["agent_gateway", "data_protection", "single_sign_on", "red_team"],
		covered: { protectedApps: 10, computers: 100, hosts: 20, mailboxes: 100, edgeInstances: 3, aiAgents: 50 },
	},
});

/** Every security tier is the Security module; the other workspaces are plugins. */
export const SECURITY_TIER_MODULES: readonly ModuleId[] = tierModules(["security"]);

/**
 * A security tier's allowances: the covered types from SECURITY_TIERS; the
 * rest (telemetry, logs, retention, uptime, AI tokens, Bot Check) as the
 * legacy tier of the same name. OWNER: tune in Base316.
 */
export const SECURITY_ALLOWANCES: Readonly<Record<SaasTier, Readonly<SaasAllowances>>> = Object.freeze(
	Object.fromEntries(
		SAAS_TIER_ORDER.map((tier) => {
			const covered = SECURITY_TIERS[tier].covered;
			const allowances = { ...SAAS_ALLOWANCES[tier] } as SaasAllowances;
			for (const type of COVERED_TYPE_ORDER) allowances[COVERED_TYPES[type].allowance] = covered[type];
			return [tier, Object.freeze(allowances)];
		})
	) as Record<SaasTier, Readonly<SaasAllowances>>
);

/** A catalog's tier allowances. */
export const allowancesOfCatalog = (catalog: SaasCatalog | null | undefined): Readonly<Record<SaasTier, Readonly<SaasAllowances>>> =>
	catalog === "security" ? SECURITY_ALLOWANCES : SAAS_ALLOWANCES;

/** A catalog's tier definitions (name, price, plan, features). */
export const tiersOfCatalog = (catalog: SaasCatalog | null | undefined) => (catalog === "security" ? SECURITY_TIERS : SAAS_TIERS);

/**
 * SHIELD: security-first pricing — the standalone products sold on the cloud
 * marketplaces (and directly), priced per unit at the Security add-on price:
 * the subscription's quantity is the unit. A marketplace that bills by the
 * hour lists Edge at EDGE_MARKETPLACE_HOURLY_USD per instance-hour.
 */
export type StandaloneProduct = "edge_firewall" | "email_security";
export const STANDALONE_ORDER: readonly StandaloneProduct[] = Object.freeze(["edge_firewall", "email_security"] as StandaloneProduct[]);
export const STANDALONE_PRODUCTS: Readonly<Record<StandaloneProduct, { name: string; description: string; monthlyPerUnit: number; covered: CoveredType; unit: string }>> = Object.freeze({
	edge_firewall: { name: "Edge Firewall", description: "Shield360 Edge: WAF, bot defense and the AI firewall in front of your apps. Priced per Edge instance.", monthlyPerUnit: 99, covered: "edgeInstances", unit: "instance" },
	email_security: { name: "Email Security", description: "Phishing and social-engineering protection for Microsoft 365 and Google mailboxes. Priced per mailbox.", monthlyPerUnit: 2, covered: "mailboxes", unit: "mailbox" },
});
/** About $0.15 an instance-hour (~$109.50 for a 730-hour month); marketplace listings only. */
export const EDGE_MARKETPLACE_HOURLY_USD = 0.15;

export const standaloneKey = (product: StandaloneProduct, interval: BillingInterval) => `${product}_${interval}`;

/**
 * SHIELD: security-first pricing — Edge Firewall as the cloud marketplaces
 * sell it: billed by the instance-hour from the marketplace metering Edge
 * already reports (lib/platform/edge/marketplace-metering.ts, the
 * shield360.edge_instance_hours and shield360.edge_gb_proxied events, SUM).
 * A Base316 plan with no base fee whose metered version prices the hours at
 * EDGE_MARKETPLACE_HOURLY_USD; GB proxied is metered but not priced. Those
 * instances are not counted again as Security Edge instances (pillar-usage.ts).
 */
export const EDGE_MARKETPLACE_PLAN_KEY = "edge_firewall_hourly";
export const EDGE_MARKETPLACE_METERS = Object.freeze({
	instanceHours: { meterKey: "shield360_edge_instance_hours", event: "shield360.edge_instance_hours", feature: "edge_instance_hours_metered", featureName: "Edge instance-hours (marketplace)", unit: "instance-hours" },
	gbProxied: { meterKey: "shield360_edge_gb_proxied", event: "shield360.edge_gb_proxied", feature: "edge_gb_proxied_metered", featureName: "Edge GB proxied (marketplace)", unit: "GB" },
});

/** The standalone product (and interval) a Base316 key sells, or null. The hourly marketplace plan is Edge Firewall, monthly. */
export function standaloneOf(key: string | null | undefined): { product: StandaloneProduct; interval: BillingInterval } | null {
	const normalised = (key || "").trim().toLowerCase();
	if (normalised === EDGE_MARKETPLACE_PLAN_KEY) return { product: "edge_firewall", interval: "monthly" };
	const match = normalised.match(/^(edge_firewall|email_security)_(monthly|annual)$/);
	return match ? { product: match[1] as StandaloneProduct, interval: match[2] as BillingInterval } : null;
}

/**
 * SHIELD: security-first pricing — when an organization with no subscription
 * (Free by default) is on the security Free rather than the legacy Free. Off
 * until SHIELD360_SECURITY_PRICING_CUTOFF (an ISO date or date-time) is set:
 * the owner sets it once Base316 sells the security plans. An organization
 * whose plan record was created since then is on the security Free (Security
 * module, its caps); one created before keeps the legacy Free (grandfathered).
 */
export function securityPricingCutoff(env: Record<string, string | undefined> = process.env): Date | null {
	const value = env.SHIELD360_SECURITY_PRICING_CUTOFF?.trim();
	if (!value) return null;
	const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * The catalog an organization's plan is read from: its key's, else (no key)
 * the security Free when its record was created since the cutoff. Pure.
 */
export function saasCatalogOf(
	planKey: string | null | undefined,
	recordCreatedAt?: Date | null,
	env: Record<string, string | undefined> = process.env
): SaasCatalog {
	const tier = saasTierOf(planKey);
	if (tier) return tier.catalog;
	if (standaloneOf(planKey)) return "security";
	if ((planKey || "").trim()) return "legacy";
	const cutoff = securityPricingCutoff(env);
	return cutoff && recordCreatedAt && !Number.isNaN(recordCreatedAt.getTime()) && recordCreatedAt >= cutoff ? "security" : "legacy";
}

export type SaasAddOn =
	| "apps"
	| "computers"
	| "spans"
	| "logs"
	// SHIELD: security-first pricing — one per covered type, on the security plans only.
	| "sec_apps"
	| "sec_computers"
	| "sec_hosts"
	| "sec_mailboxes"
	| "sec_edge"
	| "sec_agents";
/** The legacy quantity add-ons (on saas_team_* and saas_business_*). */
export const SAAS_ADD_ON_ORDER: readonly SaasAddOn[] = Object.freeze(["apps", "computers", "spans", "logs"] as SaasAddOn[]);
/** SHIELD: security-first pricing — the covered-type add-ons, in the Billing page's order. */
export const SECURITY_ADD_ON_ORDER: readonly SaasAddOn[] = Object.freeze(["sec_apps", "sec_computers", "sec_hosts", "sec_mailboxes", "sec_edge", "sec_agents"] as SaasAddOn[]);

export const SAAS_ADD_ONS: Readonly<
	Record<
		SaasAddOn,
		{
			name: string;
			/** Per unit per month, USD. */
			monthlyPerUnit: number;
			/** The allowance one unit raises, and by how much. */
			allowance: SaasAllowanceKey;
			unitAmount: number;
		}
	>
> = Object.freeze({
	// SHIELD: four-pillar billing — the same unit, sold as a protected app (Security).
	apps: { name: "Extra protected app", monthlyPerUnit: 19, allowance: "productionApps", unitAmount: 1 },
	computers: { name: "Extra computer", monthlyPerUnit: 7, allowance: "computers", unitAmount: 1 },
	// OWNER: 2026-11-03 — spans $10 to $1, logs $10 to $5.
	spans: { name: "Extra telemetry", monthlyPerUnit: 1, allowance: "telemetrySpansPerMonth", unitAmount: 1_000_000 },
	logs: { name: "Extra logs", monthlyPerUnit: 5, allowance: "logGbPerMonth", unitAmount: 10 },
	// SHIELD: security-first pricing (OWNER 2026-11-20) — the same price per unit as the overage.
	sec_apps: { name: "Extra protected app", monthlyPerUnit: 19, allowance: "productionApps", unitAmount: 1 },
	sec_computers: { name: "Extra computer", monthlyPerUnit: 5, allowance: "computers", unitAmount: 1 },
	sec_hosts: { name: "Extra server", monthlyPerUnit: 9, allowance: "hosts", unitAmount: 1 },
	sec_mailboxes: { name: "Extra mailbox", monthlyPerUnit: 2, allowance: "mailboxes", unitAmount: 1 },
	sec_edge: { name: "Extra Edge instance", monthlyPerUnit: 99, allowance: "edgeInstances", unitAmount: 1 },
	sec_agents: { name: "Extra AI agent", monthlyPerUnit: 4, allowance: "aiAgents", unitAmount: 1 },
});

/**
 * SHIELD: plans (SaaS module add-ons, OWNER: 2026-11-03) — workspaces sold
 * beside a paid tier, on or off. Each is a Base316 addon (`extra_<add-on>_<interval>`,
 * priced flat: the quantity is 1) whose entitlement enables its modules'
 * `module_<id>` features; the modules are granted from those entitlements
 * (addOnModulesFromEntitlements), never from the key alone.
 *
 * SHIELD: four-pillar billing (OWNER: 2026-11-18) — the four pillars and the
 * bundle on sale (SAAS_PILLAR_ADD_ON_ORDER):
 *
 *   engineering       $49   Engineering (developer + observability), usage-based
 *   security          $149  Security; protected apps included per tier
 *   cost              $49   Finance (the key stays `cost`, shown as Finance)
 *   compliance_risk   $199  Compliance & Risk
 *   bundle_all        $359  all four
 *
 * `compliance` ($99) and `governance` ($249) are no longer sold (archived in
 * Base316 by the catalogue sync, never deleted): a subscriber to either keeps
 * what it granted, which includes the Compliance & Risk workspace's module.
 */
export type SaasModuleAddOn =
	| "engineering"
	| "security"
	| "cost"
	| "compliance_risk"
	| "bundle_all"
	| "compliance"
	| "governance"
	// SHIELD: security-first pricing — the plugins (OWNER 2026-11-20).
	| "plugin_engineering"
	| "plugin_finance"
	| "plugin_compliance_risk"
	| "plugin_bundle";
export const SAAS_MODULE_ADD_ON_ORDER: readonly SaasModuleAddOn[] = Object.freeze([
	"plugin_engineering",
	"plugin_finance",
	"plugin_compliance_risk",
	"plugin_bundle",
	"engineering",
	"security",
	"cost",
	"compliance_risk",
	"bundle_all",
	"compliance",
	"governance",
] as SaasModuleAddOn[]);

/**
 * SHIELD: four-pillar billing — the module add-ons sold on the legacy Team and
 * Business plans, in the Billing page's order. SHIELD: security-first pricing —
 * legacy since 2026-11-20 (LEGACY_FOUR_PILLAR_ADD_ON_KEYS): holders keep them,
 * and the security plans sell the plugins instead (PLUGIN_ORDER).
 */
export const SAAS_PILLAR_ADD_ON_ORDER: readonly SaasModuleAddOn[] = Object.freeze([
	"engineering",
	"security",
	"cost",
	"compliance_risk",
	"bundle_all",
] as SaasModuleAddOn[]);

/** SHIELD: four-pillar billing — no longer sold; their holders keep them (archived in Base316). */
export const SAAS_LEGACY_MODULE_ADD_ONS: readonly SaasModuleAddOn[] = Object.freeze(["compliance", "governance"] as SaasModuleAddOn[]);

/** SHIELD: four-pillar billing — the add-on that grants every pillar; never held beside a single pillar. */
export const SAAS_BUNDLE_ADD_ON: SaasModuleAddOn = "bundle_all";

/**
 * SHIELD: security-first pricing (OWNER 2026-11-20) — the plugins, added to any
 * security plan (Free included): Engineering $49 + usage, Finance $49,
 * Compliance & Risk $199, or all three as the bundle at 20% off their sum.
 */
export const PLUGIN_ORDER: readonly SaasModuleAddOn[] = Object.freeze(["plugin_engineering", "plugin_finance", "plugin_compliance_risk", "plugin_bundle"] as SaasModuleAddOn[]);
export const PLUGIN_BUNDLE_ADD_ON: SaasModuleAddOn = "plugin_bundle";
/** The plugins the bundle replaces. */
export const PLUGIN_SINGLES: readonly SaasModuleAddOn[] = Object.freeze(["plugin_engineering", "plugin_finance", "plugin_compliance_risk"] as SaasModuleAddOn[]);
export const PLUGIN_MONTHLY = Object.freeze({ plugin_engineering: 49, plugin_finance: 49, plugin_compliance_risk: 199 });
/** The bundle's discount off the three plugins' sum. */
export const PLUGIN_BUNDLE_DISCOUNT = 0.2;
/** $297 × 0.8 = $237.60 a month: exactly 20% off the three plugins' $297. */
export const PLUGIN_BUNDLE_MONTHLY = Math.round((PLUGIN_MONTHLY.plugin_engineering + PLUGIN_MONTHLY.plugin_finance + PLUGIN_MONTHLY.plugin_compliance_risk) * (1 - PLUGIN_BUNDLE_DISCOUNT) * 100) / 100;

export const SAAS_MODULE_ADD_ONS: Readonly<
	Record<
		SaasModuleAddOn,
		{
			name: string;
			description: string;
			/** Per month, USD (annual: SAAS_ANNUAL_MONTHS of it). */
			monthly: number;
			modules: readonly ModuleId[];
		}
	>
> = Object.freeze({
	engineering: {
		name: "Engineering",
		description: "Logs, traces, metrics, infrastructure, uptime and app cost. Usage-based: no limit on apps, hosts or collectors.",
		monthly: 49,
		modules: tierModules(["observability", "developer"]),
	},
	security: {
		name: "Security",
		description: "WAF and runtime protection for your apps, detections, shadow AI, sensitive-data protection and the agent gateway.",
		monthly: 149,
		modules: tierModules(["security"]),
	},
	cost: {
		name: "Finance",
		description: "AI spend by person, team and project, budgets, and what subscriptions already cover.",
		monthly: 49,
		modules: tierModules(["finance"]),
	},
	compliance_risk: {
		name: "Compliance & Risk",
		description: "AI inventory, evidence for auditors, legal holds, risk register and compliance reporting.",
		monthly: 199,
		modules: tierModules(["compliance"]),
	},
	bundle_all: {
		name: "All four",
		description: "Engineering, Security, Finance and Compliance & Risk together.",
		monthly: 359,
		modules: MODULE_IDS,
	},
	compliance: {
		name: "Compliance",
		description: "Evidence for auditors, legal hold and compliance reporting.",
		monthly: 99,
		modules: tierModules(["compliance"]),
	},
	governance: {
		name: "Governance bundle",
		description: "Cost, Compliance and Security together.",
		monthly: 249,
		modules: tierModules(["finance", "compliance", "security"]),
	},
	// SHIELD: security-first pricing — the plugins (Engineering is the developer and observability tools).
	plugin_engineering: {
		name: "Engineering",
		description: "Logs, traces, metrics, infrastructure, uptime and app cost. Usage above the plan's included amounts: spans $0.50 per million, logs $0.40 per GB, metrics $0.10 per million.",
		monthly: PLUGIN_MONTHLY.plugin_engineering,
		modules: tierModules(["observability", "developer"]),
	},
	plugin_finance: {
		name: "Finance",
		description: "AI spend by person, team and project, budgets, and what subscriptions already cover.",
		monthly: PLUGIN_MONTHLY.plugin_finance,
		modules: tierModules(["finance"]),
	},
	plugin_compliance_risk: {
		name: "Compliance & Risk",
		description: "AI inventory, evidence for auditors, legal holds, risk register and compliance reporting. Uses the computers your Security plan already counts.",
		monthly: PLUGIN_MONTHLY.plugin_compliance_risk,
		modules: tierModules(["compliance"]),
	},
	plugin_bundle: {
		name: "All three plugins",
		description: "Engineering, Finance and Compliance & Risk together, 20% off.",
		monthly: PLUGIN_BUNDLE_MONTHLY,
		modules: tierModules(["observability", "developer", "finance", "compliance"]),
	},
});

/**
 * SHIELD: four-pillar billing — whether buying `addOn` beside the module
 * add-ons already held would hold the bundle and a single pillar together
 * (Base316 does not prevent it; the bundle already includes every pillar).
 * Answers the held add-ons in the way, or an empty list.
 */
export function bundleConflicts(addOn: SaasModuleAddOn, held: readonly SaasModuleAddOn[]): SaasModuleAddOn[] {
	// SHIELD: security-first pricing — the plugin bundle and a single plugin, the same rule.
	for (const { bundle, singles } of BUNDLE_GROUPS) {
		if (addOn === bundle) return held.filter((h) => singles.includes(h));
		if (singles.includes(addOn) && held.includes(bundle)) return [bundle];
	}
	return [];
}

/** Each bundle and the single add-ons it already includes. */
const BUNDLE_GROUPS: readonly { bundle: SaasModuleAddOn; singles: readonly SaasModuleAddOn[] }[] = Object.freeze([
	{ bundle: "bundle_all" as SaasModuleAddOn, singles: Object.freeze(["engineering", "security", "cost", "compliance_risk"] as SaasModuleAddOn[]) },
	{ bundle: "plugin_bundle" as SaasModuleAddOn, singles: PLUGIN_SINGLES },
]);

/** A module add-on is on or off: the only quantity it is bought at. */
export const SAAS_MODULE_ADD_ON_QUANTITY = 1;

/** The most units of one add-on a person may set from the Billing page; more is a conversation with sales. */
export const SAAS_ADD_ON_MAX_QUANTITY = 1_000;

export function saasPlanKey(tier: SaasTier, interval: BillingInterval): string {
	return tier === "free" ? SAAS_FREE_PLAN_KEY : `${SAAS_PLAN_PREFIX}${tier}_${interval}`;
}

export function saasAddOnKey(addOn: SaasAddOn | SaasModuleAddOn, interval: BillingInterval): string {
	return `${SAAS_ADD_ON_PREFIX}${addOn}_${interval}`;
}

/** SHIELD: plans (SaaS module add-ons) — the Base316 feature that grants a module (a BOOLEAN feature). */
export const saasModuleFeatureKey = (module: ModuleId) => `module_${module}`;

/**
 * The Base316 feature that carries each allowance: a QUANTITY feature whose
 * plan entitlement `limit` is the amount (null: unlimited). On a Base316 addon
 * the same feature is `limitPerUnit`, so each unit bought adds the limit.
 */
export const SAAS_ALLOWANCE_FEATURES: Readonly<Record<SaasAllowanceKey, string>> = Object.freeze({
	productionApps: "production_apps",
	computers: "computers",
	telemetrySpansPerMonth: "telemetry_spans",
	logGbPerMonth: "log_gb",
	retentionDays: "retention_days",
	// SHIELD: uptime monitoring.
	uptimeMonitors: "uptime_monitors",
	// SHIELD: hosted fair use.
	platformAiTokensPerMonth: "platform_ai_tokens",
	// SHIELD: free app protection.
	protectionEventsPerMonth: "protection_events",
	// SHIELD: Shield360 Bot Check.
	botCheckSites: "bot_check_sites",
	botCheckVerificationsPerMonth: "bot_check_verifications",
	// SHIELD: four-pillar billing — a METERED feature: its plan entitlement
	// `limit` is the included amount, usage above it is the overage.
	metricSamplesPerMonth: "metric_samples",
	// SHIELD: security-first pricing — QUANTITY features (the included count);
	// the overage is each one's METERED twin (SAAS_METERS).
	hosts: "hosts",
	mailboxes: "mailboxes",
	edgeInstances: "edge_instances",
	aiAgents: "ai_agents",
});

/**
 * SHIELD: four-pillar billing (OWNER: 2026-11-18) — what Shield360 reports to
 * Base316 every day (lib/billing/pillar-metering.ts) and Base316 bills above
 * the included amount. Base316 prices usage only on plan versions, so each is
 * a METERED feature backed by a meter (`valueProperty` "value") with a
 * PER_UNIT price on the MONTHLY Team and Business versions (catalogue.ts
 * saasPillarVersions); its entitlement `limit` there is the tier's included
 * amount (`allowance`).
 *
 *   spans            SUM  daily spans kept                 $0.50 per 1M
 *   logGb            SUM  daily log GB kept (8 decimals)    $0.40 per GB
 *   metricSamples    SUM  daily metric data points kept     $0.10 per 1M
 *   protectedApps    MAX  month-to-date protected apps      $19 per app
 *   computers        MAX  month-to-date active computers    $7 per computer
 *
 * The SUM meters get the day's own amount (a delta), never a running total.
 * The MAX meters get the calendar month's distinct count so far, less the
 * units the organization bought as `extra_apps` / `extra_computers` add-ons
 * (those raise the allowance and are billed already), so nothing is billed twice.
 */
export type SaasMeterId =
	| "spans"
	| "logGb"
	| "metricSamples"
	| "protectedApps"
	| "computers"
	// SHIELD: security-first pricing — MAX meters for the covered types added 2026-11-20.
	| "hosts"
	| "mailboxes"
	| "edgeInstances"
	| "aiAgents";
// SHIELD: four-pillar billing (OWNER 2026-11-18) — SaaS telemetry lives only in
// Shield360-managed ClickHouse, so every environment is metered alike (no
// bring-your-own-ClickHouse meters; self-hosted is not metered here at all).
export const SAAS_METER_ORDER: readonly SaasMeterId[] = Object.freeze(["spans", "logGb", "metricSamples", "protectedApps", "computers"] as SaasMeterId[]);

export type SaasMeterDefinition = {
	/** The METERED Base316 feature the price and the included amount hang on. */
	feature: string;
	featureName: string;
	/** The Base316 meter's key and the event name it counts. */
	meterKey: string;
	event: string;
	aggregation: "SUM" | "MAX";
	unit: string;
	/** USD per unit above the included amount, as Base316's decimal string. */
	unitPrice: string;
	/** The allowance that is the included amount. */
	allowance: SaasAllowanceKey;
};

export const SAAS_METERS: Readonly<Record<SaasMeterId, SaasMeterDefinition>> = Object.freeze({
	spans: { feature: "spans_metered", featureName: "Telemetry spans (metered)", meterKey: "shield360_spans", event: "shield360.telemetry_spans", aggregation: "SUM", unit: "spans", unitPrice: "0.0000005", allowance: "telemetrySpansPerMonth" },
	logGb: { feature: "logs_gb", featureName: "Logs (GB, metered)", meterKey: "shield360_log_gb", event: "shield360.log_gb", aggregation: "SUM", unit: "GB", unitPrice: "0.40", allowance: "logGbPerMonth" },
	metricSamples: { feature: "metric_samples", featureName: "Metric samples (metered)", meterKey: "shield360_metric_samples", event: "shield360.metric_samples", aggregation: "SUM", unit: "samples", unitPrice: "0.0000001", allowance: "metricSamplesPerMonth" },
	protectedApps: { feature: "protected_apps_metered", featureName: "Protected apps (metered)", meterKey: "shield360_protected_apps", event: "shield360.protected_apps", aggregation: "MAX", unit: "apps", unitPrice: "19.00", allowance: "productionApps" },
	computers: { feature: "computers_metered", featureName: "Computers (metered)", meterKey: "shield360_computers", event: "shield360.computers", aggregation: "MAX", unit: "computers", unitPrice: "7.00", allowance: "computers" },
	// SHIELD: security-first pricing — priced only on the security plans' versions (SECURITY_UNIT_PRICES).
	hosts: { feature: "hosts_metered", featureName: "Servers (metered)", meterKey: "shield360_hosts", event: "shield360.hosts", aggregation: "MAX", unit: "servers", unitPrice: "9.00", allowance: "hosts" },
	mailboxes: { feature: "mailboxes_metered", featureName: "Mailboxes (metered)", meterKey: "shield360_mailboxes", event: "shield360.mailboxes", aggregation: "MAX", unit: "mailboxes", unitPrice: "2.00", allowance: "mailboxes" },
	edgeInstances: { feature: "edge_instances_metered", featureName: "Edge instances (metered)", meterKey: "shield360_edge_instances", event: "shield360.edge_instances", aggregation: "MAX", unit: "instances", unitPrice: "99.00", allowance: "edgeInstances" },
	aiAgents: { feature: "ai_agents_metered", featureName: "AI agents (metered)", meterKey: "shield360_ai_agents", event: "shield360.ai_agents", aggregation: "MAX", unit: "agents", unitPrice: "4.00", allowance: "aiAgents" },
});

/**
 * SHIELD: security-first pricing (OWNER 2026-11-20) — every meter a security
 * plan's metered version prices: the six covered types (MAX, the month's
 * count) and the Engineering plugin's usage (SUM, daily deltas).
 */
export const SECURITY_METER_ORDER: readonly SaasMeterId[] = Object.freeze([
	"protectedApps",
	"computers",
	"hosts",
	"mailboxes",
	"edgeInstances",
	"aiAgents",
	"spans",
	"logGb",
	"metricSamples",
] as SaasMeterId[]);

/** The Engineering plugin's usage meters: reported only while the organization holds the plugin. */
export const ENGINEERING_USAGE_METERS: readonly SaasMeterId[] = Object.freeze(["spans", "logGb", "metricSamples"] as SaasMeterId[]);

/** SHIELD: security-first pricing — USD per unit above the included amount on a security plan, as Base316's decimal string. */
export const SECURITY_UNIT_PRICES: Readonly<Record<SaasMeterId, string>> = Object.freeze({
	protectedApps: "19.00",
	computers: "5.00",
	hosts: "9.00",
	mailboxes: "2.00",
	edgeInstances: "99.00",
	aiAgents: "4.00",
	spans: "0.0000005",
	logGb: "0.40",
	metricSamples: "0.0000001",
});

/** A meter's price per unit on a catalog's plans (the legacy computers stay $7). */
export const meterUnitPriceFor = (id: SaasMeterId, catalog: SaasCatalog): string => (catalog === "security" ? SECURITY_UNIT_PRICES[id] : SAAS_METERS[id].unitPrice);

/**
 * SHIELD: four-pillar billing (OWNER 2026-11-18) — the abuse guard on paid
 * plans: a hard ceiling per signal (spans, logs, metric samples) at this many
 * times the plan's included amount for the period (a month, or the year on an
 * annual plan), counted across all the organization's environments. Past it,
 * NEW data of that signal is dropped at ingest and counted as capped_ceiling,
 * until the period resets or the ceiling is raised. An organization's plan
 * record can set its own (`limitOverrides.ingestCeilings`: { spans, logs,
 * metrics }, absolute amounts per period, logs in GB; null for none), as an
 * Enterprise contract does. OWNER: tune per tier.
 */
export const SAAS_ABUSE_CEILING_MULTIPLIER: Readonly<Record<SaasTier | "default", number>> = Object.freeze({ free: 1, team: 10, business: 10, default: 10 });

/** Who is told, and when: of the included amount (80%, 100%) and of the ceiling (50%, 90%, 100%). */
export const ABUSE_CEILING_ALERTS = Object.freeze({ includedPercents: [80, 100] as const, ceilingPercents: [50, 90, 100] as const });

export type CeilingSignal = "spans" | "logs" | "metrics";

/** The ceilings an organization's plan record sets for itself (limitOverrides.ingestCeilings), logs in GB. */
export function ceilingOverridesFrom(limitOverrides: unknown): Partial<Record<CeilingSignal, number | null>> {
	const raw = limitOverrides && typeof limitOverrides === "object" ? (limitOverrides as Record<string, unknown>).ingestCeilings : null;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Partial<Record<CeilingSignal, number | null>> = {};
	for (const signal of ["spans", "logs", "metrics"] as CeilingSignal[]) {
		const v = (raw as Record<string, unknown>)[signal];
		if (v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0)) out[signal] = v as number | null;
	}
	return out;
}

/** A period's ceiling: the record's own, else the included amount × the tier's multiplier; null: none. Pure. */
export function abuseCeiling(signal: CeilingSignal, included: number | null, tier: SaasTier | null, overrides: Partial<Record<CeilingSignal, number | null>>): number | null {
	if (signal in overrides) return overrides[signal] ?? null;
	if (included === null) return null;
	return included * SAAS_ABUSE_CEILING_MULTIPLIER[tier ?? "default"];
}

/** SHIELD: four-pillar billing — the overage rates as numbers, for estimates (the bill is Base316's). */
export const PILLAR_OVERAGE_RATES = Object.freeze({
	spansPerMillion: 0.5,
	logsPerGb: 0.4,
	metricSamplesPerMillion: 0.1,
	protectedApp: 19,
	computer: 7,
});

/**
 * One feature as Base316 evaluates it for a customer (GET
 * /v1/customers/:id/entitlements, `data[]`): the plan's terms plus what the
 * subscription's addons grant, already scaled by the quantities. `limit` null
 * is unlimited only when the feature is granted.
 */
export type Base316FeatureEvaluation = {
	featureKey: string;
	allowed: boolean;
	reason: string | null;
	limit: number | string | null;
	source?: {
		plan?: { planKey?: string; planVersionId?: string; listed?: boolean } | null;
		/** SHIELD: plans (SaaS module add-ons) — what the subscription's addons add; null when none grants it. */
		addons?: { granted?: boolean; limit?: number | null } | null;
	} | null;
};

/** Refusals that mean the feature is not granted at all, so its `limit` says nothing. */
const NOT_GRANTED = new Set(["CUSTOMER_NOT_FOUND", "FEATURE_NOT_FOUND", "NO_SUBSCRIPTION", "SUBSCRIPTION_INACTIVE", "ENTITLEMENT_REQUIRED"]);

const entitlementLimit = (value: string | number | null): number | null | undefined => {
	if (value === null) return null;
	const n = typeof value === "number" ? value : Number(value);
	return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
};

/**
 * SHIELD: plans (SaaS) — what an organisation may use, as Base316 evaluates
 * it: each allowance's effective limit (base plan plus every addon on the
 * subscription — Base316 does the adding), or the tier's default (Draft A)
 * where Base316 grants no such feature or answers something unreadable.
 */
export function allowancesFromEntitlements(tier: SaasTier, rows: readonly Base316FeatureEvaluation[], interval: BillingInterval = "monthly", catalog: SaasCatalog = "legacy"): SaasAllowances {
	// SHIELD: security-first pricing — the catalog's defaults where Base316 grants no such feature.
	const out = { ...allowancesOfCatalog(catalog)[tier] } as SaasAllowances;
	for (const key of SAAS_ALLOWANCE_KEYS) {
		const row = rows.find((r) => r && r.featureKey === SAAS_ALLOWANCE_FEATURES[key]);
		if (!row || (!row.allowed && NOT_GRANTED.has(String(row.reason)))) continue;
		const value = entitlementLimit(row.limit);
		if (value === undefined) continue;
		// SHIELD: four-pillar billing — on an annual metered version a SUM meter's
		// feature carries the YEAR's allowance (monthly × 12); the allowance here is a month's.
		out[key] = interval === "annual" && value !== null && YEARLY_ON_ANNUAL.has(key) ? Math.round(value / ANNUAL_ALLOWANCE_MONTHS) : value;
	}
	return out;
}

/** SHIELD: four-pillar billing — months in an annual metered version's allowance (monthly included × 12). */
export const ANNUAL_ALLOWANCE_MONTHS = 12;

/** SHIELD: four-pillar billing — allowances whose feature is a SUM meter's, so a year's on an annual version. */
const YEARLY_ON_ANNUAL: ReadonlySet<SaasAllowanceKey> = new Set(["metricSamplesPerMonth"] as SaasAllowanceKey[]);

/**
 * SHIELD: plans (SaaS module add-ons) — the modules the subscription's addons
 * grant, as Base316 evaluates them: each `module_<id>` feature that is allowed
 * and that an addon grants (`source.addons`, or, from a Base316 that does not
 * say, a plan that does not list it). A module the base plan's entitlements
 * list is not read here: what a tier grants is decided by its key
 * (base316KeyTerms), so a plan version that still lists Finance grants nothing
 * extra.
 */
export function addOnModulesFromEntitlements(rows: readonly Base316FeatureEvaluation[]): ModuleId[] {
	const found: ModuleId[] = [];
	for (const id of MODULE_IDS) {
		const row = rows.find((r) => r && r.featureKey === saasModuleFeatureKey(id));
		if (!row || row.allowed !== true) continue;
		const addons = row.source?.addons;
		const byAddOn = addons ? addons.granted === true : addons === undefined && row.source?.plan?.listed === false;
		if (byAddOn) found.push(id);
	}
	return found;
}

/** SHIELD: four-pillar billing — whether the stored evaluation is of a metered plan version (effective_limits.meteredVersion). */
export function readStoredMetered(value: unknown): boolean {
	return Boolean(value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>).meteredVersion === true);
}

/** SHIELD: four-pillar billing (OWNER 2026-11-18) — prepaid blocks not sold on a metered plan version: usage there is billed per unit. */
export const PREPAID_BLOCK_ADD_ONS: readonly SaasAddOn[] = Object.freeze(["spans", "logs"] as SaasAddOn[]);

/** SHIELD: plans (SaaS module add-ons) — the add-on modules stored on the plan record (effective_limits.addOnModules). */
export function readStoredAddOnModules(value: unknown): ModuleId[] {
	if (!value || typeof value !== "object" || Array.isArray(value)) return [];
	const raw = (value as Record<string, unknown>).addOnModules;
	return Array.isArray(raw) ? MODULE_IDS.filter((id) => raw.includes(id)) : [];
}

/**
 * The SaaS base tier (and its interval) a Base316 key sells, or null.
 * SHIELD: security-first pricing — and which catalog: `saas_*` legacy,
 * `security_*` the security-first plans.
 */
export function saasTierOf(key: string | null | undefined): { tier: SaasTier; interval: BillingInterval; catalog: SaasCatalog } | null {
	const normalised = (key || "").trim().toLowerCase();
	if (normalised === SAAS_FREE_PLAN_KEY) return { tier: "free", interval: "monthly", catalog: "legacy" };
	if (normalised === SECURITY_FREE_PLAN_KEY) return { tier: "free", interval: "monthly", catalog: "security" };
	const match = normalised.match(/^(saas|security)_(team|business)_(monthly|annual)$/);
	return match ? { tier: match[2] as SaasTier, interval: match[3] as BillingInterval, catalog: match[1] === "security" ? "security" : "legacy" } : null;
}

/** The SaaS quantity add-on (and its interval) a Base316 addon key sells, or null. */
export function saasAddOnOf(key: string | null | undefined): { addOn: SaasAddOn; interval: BillingInterval } | null {
	const match = (key || "").trim().toLowerCase().match(/^extra_(apps|computers|spans|logs|sec_apps|sec_computers|sec_hosts|sec_mailboxes|sec_edge|sec_agents)_(monthly|annual)$/);
	return match ? { addOn: match[1] as SaasAddOn, interval: match[2] as BillingInterval } : null;
}

/** SHIELD: plans (SaaS module add-ons) — the module add-on (and its interval) a Base316 addon key sells, or null. */
export function saasModuleAddOnOf(key: string | null | undefined): { addOn: SaasModuleAddOn; interval: BillingInterval } | null {
	const match = (key || "")
		.trim()
		.toLowerCase()
		.match(/^extra_(engineering|security|cost|compliance_risk|bundle_all|compliance|governance|plugin_engineering|plugin_finance|plugin_compliance_risk|plugin_bundle)_(monthly|annual)$/);
	return match ? { addOn: match[1] as SaasModuleAddOn, interval: match[2] as BillingInterval } : null;
}

/** SHIELD: security-first pricing — whether an add-on key is a plugin (sold on every security plan, Free included). */
export function isPluginKey(key: string | null | undefined): boolean {
	const terms = saasModuleAddOnOf(key);
	return Boolean(terms && PLUGIN_ORDER.includes(terms.addOn));
}

/** Whether a key is one of Shield360's SaaS add-ons on the subscription: a quantity or a module add-on. */
export const isSaasExtraKey = (key: string | null | undefined) => Boolean(saasAddOnOf(key) || saasModuleAddOnOf(key));

/**
 * SHIELD: product modules — the modules every hosted organisation can read
 * at the discovery tier, whatever it subscribes to: Security's discovery view
 * (shadow AI, AI accounts, people and computers), read-only. Free is where
 * finding the shadow AI is the argument for buying the rest; enforcement and
 * configuration stay with the full module. Which routes the tier opens is in
 * lib/modules/routes.ts (DISCOVERY_API_ROUTES, DISCOVERY_PAGE_ROUTES).
 */
export const DISCOVERY_MODULES: readonly ModuleId[] = Object.freeze(["security"] as ModuleId[]);

/**
 * OWNER: when plain Team keys stopped granting every module — the deploy date
 * of the change that put module SKUs on sale. A plain-key subscription created
 * before it keeps every module; one created since is the Team plan's
 * `modules`. SHIELD360_LEGACY_PLAN_CUTOFF (an ISO date or date-time) overrides,
 * so the cutoff can be set to the moment the deploy actually happened.
 */
export const LEGACY_MODULES_CUTOFF = "2026-10-14T00:00:00.000Z";

function cutoffFrom(raw: string | undefined, fallback: string): Date {
	const value = raw?.trim();
	const parsed = value ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value) : null;
	return parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date(fallback);
}

export function legacyModulesCutoff(env: Record<string, string | undefined> = process.env): Date {
	return cutoffFrom(env.SHIELD360_LEGACY_PLAN_CUTOFF, LEGACY_MODULES_CUTOFF);
}

/**
 * OWNER: when the SaaS tiers stopped granting Cost (Team) and Cost, Security
 * and Compliance (Business) — the deploy of module add-ons ("Phase G",
 * 2026-11-03). A saas_team_* or saas_business_* subscription created before it
 * keeps SAAS_LEGACY_TIER_MODULES; one created since gets SAAS_TIER_MODULES and
 * buys the rest as add-ons. SHIELD360_SAAS_LEGACY_PLAN_CUTOFF (an ISO date or
 * date-time) overrides, so it can be set to the moment the deploy happened.
 */
export const SAAS_LEGACY_MODULES_CUTOFF = "2026-11-05T00:00:00.000Z";

export function saasLegacyModulesCutoff(env: Record<string, string | undefined> = process.env): Date {
	return cutoffFrom(env.SHIELD360_SAAS_LEGACY_PLAN_CUTOFF, SAAS_LEGACY_MODULES_CUTOFF);
}

/**
 * The modules a SaaS tier's subscription grants: the legacy set when it was
 * created before the SaaS cutoff. Unknown (null) is legacy, as for the plain
 * Team keys (isLegacySubscription): an unknown date is never taken as new.
 */
export function saasTierModules(tier: SaasTier, subscribedAt?: Date | null, env: Record<string, string | undefined> = process.env): readonly ModuleId[] {
	// SHIELD: four-pillar billing — once the owner sets the pillar cutoff, a
	// Team or Business subscription created since is the platform alone:
	// Engineering is the `engineering` add-on (Free keeps it, with Free limits).
	const pillarCutoff = saasPillarCutoff(env);
	if (pillarCutoff && subscribedAt && !Number.isNaN(subscribedAt.getTime()) && subscribedAt >= pillarCutoff) return SAAS_PILLAR_TIER_MODULES[tier];
	return isLegacySubscription(subscribedAt, saasLegacyModulesCutoff(env)) ? SAAS_LEGACY_TIER_MODULES[tier] : SAAS_TIER_MODULES[tier];
}

/**
 * SHIELD: four-pillar billing (OWNER: 2026-11-18) — what each tier grants
 * under the four pillars: Free is Engineering at Free limits; Team and
 * Business are the platform, and every pillar is an add-on.
 */
export const SAAS_PILLAR_TIER_MODULES: Readonly<Record<SaasTier, readonly ModuleId[]>> = Object.freeze({
	free: tierModules(["observability", "developer"]),
	team: tierModules([]),
	business: tierModules([]),
});

/**
 * SHIELD: four-pillar billing — when Team and Business stop including
 * Engineering (SAAS_PILLAR_TIER_MODULES). Off until SHIELD360_SAAS_PILLAR_CUTOFF
 * (an ISO date or date-time) is set: the owner sets it once Base316 sells the
 * `extra_engineering_*` add-on, so nobody buys a tier that grants less than
 * the Billing page offers. A subscription created before it keeps its tier's modules.
 */
export function saasPillarCutoff(env: Record<string, string | undefined> = process.env): Date | null {
	const value = env.SHIELD360_SAAS_PILLAR_CUTOFF?.trim();
	if (!value) return null;
	const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export type Base316KeyTerms =
	| {
			kind: "plan";
			plan: PlanKey;
			modules: readonly ModuleId[];
			sku: string | null;
			perComputer?: boolean;
			/** SHIELD: plans (SaaS) — the base tier, for a `saas_` key. */
			saasTier?: SaasTier;
			/** SHIELD: security-first pricing — the catalog the tier is from. */
			saasCatalog?: SaasCatalog;
			/** SHIELD: security-first pricing — a standalone product (its quantity is the unit). */
			standalone?: StandaloneProduct;
	  }
	| { kind: "addon"; modules: readonly ModuleId[]; sku: string }
	/** SHIELD: plans (SaaS) — a quantity add-on (`extra_`): raises an allowance, grants no module. */
	| { kind: "quantity"; modules: readonly ModuleId[]; addOn: SaasAddOn; interval: BillingInterval }
	/**
	 * SHIELD: plans (SaaS module add-ons) — a module add-on (`extra_cost_*`…).
	 * `modules` is what it sells; the grant is read from Base316's entitlements
	 * (addOnModulesFromEntitlements), since it is an addon, not a subscription.
	 */
	| { kind: "module"; modules: readonly ModuleId[]; addOn: SaasModuleAddOn; interval: BillingInterval }
	| { kind: "unknown" };

const NO_MODULES: readonly ModuleId[] = Object.freeze([] as ModuleId[]);

const BILLING_SUFFIX = /_(monthly|annual)$/;

/**
 * Whether a subscription created at `subscribedAt` keeps what a plain plan key
 * granted before module SKUs. Unknown (null): yes — only records written since
 * the cutoff carry the date, so a missing one is an existing customer.
 */
export function isLegacySubscription(subscribedAt: Date | null | undefined, cutoff: Date = legacyModulesCutoff()): boolean {
	if (!subscribedAt || Number.isNaN(subscribedAt.getTime())) return true;
	return subscribedAt < cutoff;
}

/**
 * What a Base316 plan key sells: a plan (with its modules), an add-on, or
 * nothing we know. `subscribedAt` is when the subscription was created, which
 * decides what a plain key grants (isLegacySubscription).
 */
export function base316KeyTerms(key: string | null | undefined, subscribedAt?: Date | null): Base316KeyTerms {
	const normalised = (key || "").trim().toLowerCase();
	if (!normalised) return { kind: "unknown" };
	// SHIELD: plans (SaaS) — base tiers and quantity add-ons, read first.
	const saas = saasTierOf(normalised);
	if (saas?.catalog === "security") {
		// SHIELD: security-first pricing — every tier is the Security module; plugins add the rest.
		return { kind: "plan", plan: SECURITY_TIERS[saas.tier].plan, modules: SECURITY_TIER_MODULES, sku: null, saasTier: saas.tier, saasCatalog: "security" };
	}
	if (saas) {
		// SHIELD: plans (SaaS module add-ons) — grandfathered before the SaaS cutoff.
		return { kind: "plan", plan: SAAS_TIERS[saas.tier].plan, modules: saasTierModules(saas.tier, subscribedAt), sku: null, saasTier: saas.tier, saasCatalog: "legacy" };
	}
	// SHIELD: security-first pricing — a standalone product: the Security module, its own unit only.
	const standalone = standaloneOf(normalised);
	if (standalone) return { kind: "plan", plan: "team", modules: SECURITY_TIER_MODULES, sku: null, saasCatalog: "security", standalone: standalone.product };
	const extra = saasAddOnOf(normalised);
	if (extra) return { kind: "quantity", modules: NO_MODULES, addOn: extra.addOn, interval: extra.interval };
	const moduleAddOn = saasModuleAddOnOf(normalised);
	if (moduleAddOn) {
		return { kind: "module", modules: SAAS_MODULE_ADD_ONS[moduleAddOn.addOn].modules, addOn: moduleAddOn.addOn, interval: moduleAddOn.interval };
	}
	// SHIELD: plans — the self-serve tiers, priced per computer (grandfathered).
	const selfServe = selfServeTierOf(normalised);
	if (selfServe) return { kind: "plan", plan: "team", modules: SELF_SERVE_TIERS[selfServe].modules, sku: null, perComputer: true };
	for (const plan of PLAN_ORDER) {
		const definition = PLANS[plan];
		if (definition.base316PlanKeys.includes(normalised)) {
			const legacy = definition.legacyModules && isLegacySubscription(subscribedAt);
			return { kind: "plan", plan, modules: legacy ? definition.legacyModules! : definition.modules, sku: null };
		}
	}
	const bare = normalised.replace(BILLING_SUFFIX, "");
	if (bare.startsWith(ADD_ON_KEY_PREFIX)) {
		const name = bare.slice(ADD_ON_KEY_PREFIX.length);
		const sku = MODULE_SKUS[name];
		return sku ? { kind: "addon", modules: sku, sku: name } : { kind: "unknown" };
	}
	const [tier, ...rest] = bare.split("_");
	const name = rest.join("_");
	const sku = MODULE_SKUS[name];
	if (sku && (tier === "team" || tier === "enterprise")) return { kind: "plan", plan: tier as PlanKey, modules: sku, sku: name };
	return { kind: "unknown" };
}

/**
 * Whether a Base316 key is an add-on subscription (which never decides the
 * plan): a module SKU (`addon_`) or, SHIELD: plans (SaaS), a quantity add-on
 * (`extra_`). Quantity add-ons are Base316 addons on the one subscription
 * now; an `extra_` *plan* subscription from before (the plans are archived)
 * is still never read as the base plan.
 */
export const isAddOnKey = (key: string | null | undefined) => {
	const normalised = (key || "").trim().toLowerCase();
	return normalised.startsWith(ADD_ON_KEY_PREFIX) || normalised.startsWith(SAAS_ADD_ON_PREFIX);
};

/**
 * The modules a plan key grants. A key we do not know is somebody paying for
 * something: every module, logged, the way planForBase316Key treats it as Team.
 */
export function modulesForBase316Key(
	key: string | null | undefined,
	fallback: PlanKey,
	subscribedAt?: Date | null
): readonly ModuleId[] {
	const terms = base316KeyTerms(key, subscribedAt);
	if (terms.kind !== "unknown") return terms.modules;
	if (!key) {
		const definition = PLANS[fallback];
		return definition.legacyModules && isLegacySubscription(subscribedAt) ? definition.legacyModules : definition.modules;
	}
	console.error(`Base316 key "${key}" is not in the module catalog; granting every module.`);
	return MODULE_IDS;
}

/** A live add-on subscription, as kept on the plan record. */
export type PlanAddOn = { key: string; subscriptionId?: string; quantity?: number | null; status?: string; currentPeriodEnd?: string | null };

/** Reads organisation_plans.add_ons, dropping anything malformed. */
export function readAddOns(value: unknown): PlanAddOn[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(item): item is PlanAddOn => !!item && typeof item === "object" && typeof (item as PlanAddOn).key === "string"
	);
}

/**
 * The modules of a SKU that its subscription quantity counts seats for: those
 * priced in the SKU's quantity unit (skuQuantityUnit). Compliance, priced per
 * organisation, never has seats.
 */
export function seatedModules(sku: string): ModuleId[] {
	const unit = skuQuantityUnit(sku);
	if (!unit) return [];
	return (MODULE_SKUS[sku] || []).filter((id) => MODULE_LIST_PRICES[id].unit === unit);
}

/**
 * The modules a subscription grants: the plan's (Personal's once it is paused
 * or cancelled), and each live add-on's. Seats per module are the quantity of
 * the SKU subscription that sells them, for the modules it counts seats of
 * (seatedModules); the largest wins.
 */
export function modulesForSubscription(input: {
	effectivePlan: PlanKey;
	plan: PlanKey;
	planKey: string | null | undefined;
	addOns: PlanAddOn[];
	/** When the plan's subscription was created (isLegacySubscription). */
	subscribedAt?: Date | null;
	/** The plan subscription's quantity. */
	quantity?: number | null;
	/**
	 * SHIELD: plans (SaaS module add-ons) — modules Base316 grants through
	 * addons on the subscription (readStoredAddOnModules), counted only while
	 * the plan is live.
	 */
	addOnModules?: readonly ModuleId[];
}): { modules: ModuleId[]; seats: Partial<Record<ModuleId, number>> } {
	const live = input.effectivePlan === input.plan;
	const found = new Set<ModuleId>(
		live ? modulesForBase316Key(input.planKey, input.plan, input.subscribedAt) : PLANS[input.effectivePlan].modules
	);
	const seats: Partial<Record<ModuleId, number>> = {};
	const count = (sku: string | null, quantity: number | null | undefined) => {
		if (!sku || typeof quantity !== "number" || !Number.isInteger(quantity) || quantity <= 0) return;
		for (const id of seatedModules(sku)) seats[id] = Math.max(seats[id] ?? 0, quantity);
	};
	if (live) {
		const terms = base316KeyTerms(input.planKey, input.subscribedAt);
		if (terms.kind === "plan") count(terms.sku, input.quantity);
		for (const id of input.addOnModules ?? []) if (isModuleId(id)) found.add(id);
	}
	for (const addOn of input.addOns) {
		const terms = base316KeyTerms(addOn.key);
		const granted = terms.kind === "addon" ? terms.modules : modulesForBase316Key(addOn.key, "team");
		for (const id of granted) if (isModuleId(id)) found.add(id);
		if (terms.kind === "addon") count(terms.sku, addOn.quantity);
	}
	// SHIELD: product modules — a key sold as Developer still brings
	// Observability (catalog.ts MODULE_IMPLIES); the implied module has no seats.
	return { modules: withImpliedModules(found), seats };
}

// ------------------------------------------------------------ list prices
//
// SHIELD: product modules — what each module and bundle costs, in USD, as
// data. OWNER: commercial decisions (2026-10), gathered here so the Base316
// catalogue (catalogue.ts, scripts/billing/catalogue-sync.js) and the sales
// reference (docs/runbooks/sales-pricing.md, never published) come from one
// place. Never put these figures in docs/latest/, which is published. The public
// website says "pricing on application"; these are for sales.
//
//   developer    $25 per developer per month; annual is 10 months
//   observability  for now the same as developer (OWNER: set its own price
//                with the Apps plans); not a SKU yet, so nothing bills it
//   finance      $3 per monitored employee per month, at least $750 a month
//   security     $5 per monitored employee per month
//   compliance   $20,000 per organisation per year (annual only)
//   governance   compliance + security, 15% off their sum
//   complete     all four, 22% off their sum

export const PRICE_CURRENCY = "USD";

export type BillingInterval = "monthly" | "annual";

/** What a module's quantity counts. */
export type PriceUnit = "developer" | "monitored_employee" | "organisation";

export type ModuleListPrice = {
	unit: PriceUnit;
	/** Per unit per month; null for a module priced per organisation. */
	perUnitMonthly: number | null;
	/** Months an annual term costs, per unit (10: two months free). */
	annualMonths: number;
	/** The smallest monthly charge, whatever the quantity; null for none. */
	minimumMonthly: number | null;
	/** Per organisation per year, for a module priced per organisation. */
	flatAnnual: number | null;
	intervals: readonly BillingInterval[];
};

export const MODULE_LIST_PRICES: Readonly<Record<ModuleId, ModuleListPrice>> = Object.freeze({
	developer: { unit: "developer", perUnitMonthly: 25, annualMonths: 10, minimumMonthly: null, flatAnnual: null, intervals: ["monthly", "annual"] },
	// OWNER: a placeholder equal to Developer's until the Apps plans price it.
	observability: { unit: "developer", perUnitMonthly: 25, annualMonths: 10, minimumMonthly: null, flatAnnual: null, intervals: ["monthly", "annual"] },
	finance: { unit: "monitored_employee", perUnitMonthly: 3, annualMonths: 12, minimumMonthly: 750, flatAnnual: null, intervals: ["monthly", "annual"] },
	security: { unit: "monitored_employee", perUnitMonthly: 5, annualMonths: 12, minimumMonthly: null, flatAnnual: null, intervals: ["monthly", "annual"] },
	compliance: { unit: "organisation", perUnitMonthly: null, annualMonths: 12, minimumMonthly: null, flatAnnual: 20_000, intervals: ["annual"] },
});

/** Bundles: the fraction taken off the sum of their modules' list prices. */
export const BUNDLE_DISCOUNTS: Readonly<Record<string, number>> = Object.freeze({
	governance: 0.15,
	complete: 0.22,
});

/**
 * Design partners: half off the first year. A Base316 coupon counts billing
 * periods, so there is one per interval (catalogue.ts).
 */
export const DESIGN_PARTNER_DISCOUNT = Object.freeze({ percentOff: 50, months: 12 });

/**
 * Partners and resellers: 25% off list. Applied by sales on the order, not a
 * catalogue object; documented here so the number lives with the others.
 */
export const PARTNER_DISCOUNT_PERCENT = 25;

/**
 * The unit a SKU's subscription quantity counts: the unit its per-unit modules
 * share. A bundle mixing developers and monitored employees counts monitored
 * employees; its developers are seats on an addon_developer subscription
 * (catalogue.ts). Null for a SKU priced per organisation.
 */
export function skuQuantityUnit(sku: string): PriceUnit | null {
	const units = new Set((MODULE_SKUS[sku] || []).map((id) => MODULE_LIST_PRICES[id].unit).filter((u) => u !== "organisation"));
	if (units.has("monitored_employee")) return "monitored_employee";
	if (units.has("developer")) return "developer";
	return null;
}

/** Billing intervals a SKU is sold on: those every module in it is sold on. */
export function skuIntervals(sku: string): BillingInterval[] {
	const modules = MODULE_SKUS[sku] || [];
	return (["monthly", "annual"] as BillingInterval[]).filter((interval) =>
		modules.every((id) => MODULE_LIST_PRICES[id].intervals.includes(interval))
	);
}

// OWNER: the dashboard-member guard on a paid plan. Members are free — the
// quantity bought is monitored people — so this is not a sales limit, only a
// brake on one subscription being shared out as a free dashboard for an
// unrelated crowd: the larger of `floor` and `perMonitoredPerson` × quantity.
// A customer buying 200 monitored people may have 2,000 dashboard members.
// SHIELD360_MEMBER_GUARD_FLOOR and SHIELD360_MEMBER_GUARD_PER_PERSON override;
// an Enterprise contract sets its own (limitOverrides.seats) or none.
export const MEMBER_GUARD = {
	floor: 25,
	perMonitoredPerson: 10,
};

/**
 * The dashboard members a paid plan allows for `quantity` monitored people.
 *
 * SHIELD: four-pillar billing (OWNER: 2026-11-18) — users are unlimited on
 * paid plans: what is left is an abuse guard far above any real team,
 * PAID_MEMBER_ABUSE_GUARD (10,000 members and invitations, or
 * SHIELD360_PAID_MEMBER_GUARD), never less than the old per-person guard.
 * Free stays one person (Personal's `seats`) until the owner decides otherwise.
 */
export function memberGuardFor(quantity: number, env: Record<string, string | undefined> = process.env): number {
	const floor = numberFromEnv("SHIELD360_MEMBER_GUARD_FLOOR", MEMBER_GUARD.floor, env);
	const perPerson = numberFromEnv("SHIELD360_MEMBER_GUARD_PER_PERSON", MEMBER_GUARD.perMonitoredPerson, env);
	const abuse = numberFromEnv("SHIELD360_PAID_MEMBER_GUARD", PAID_MEMBER_ABUSE_GUARD, env);
	return Math.max(floor, quantity * perPerson, abuse);
}

/** SHIELD: four-pillar billing — the paid plans' only member limit: an abuse guard, not a seat count. */
export const PAID_MEMBER_ABUSE_GUARD = 10_000;

const LIMIT_KEYS: LimitKey[] = [
	"seats",
	"projects",
	"devices",
	"aiAssistantMessagesPerMonth",
	// SHIELD: hosted fair use.
	"platformAiTokensPerMonth",
	"telemetrySpansPerMonth",
	// SHIELD: plans (SaaS).
	"productionApps",
	"logGbPerMonth",
	"retentionDays",
	// SHIELD: uptime monitoring.
	"uptimeMonitors",
	// SHIELD: free app protection.
	"protectionEventsPerMonth",
	// SHIELD: Shield360 Bot Check.
	"botCheckSites",
	"botCheckVerificationsPerMonth",
	// SHIELD: four-pillar billing.
	"metricSamplesPerMonth",
	// SHIELD: security-first pricing.
	"hosts",
	"mailboxes",
	"edgeInstances",
	"aiAgents",
];

/**
 * SHIELD: plans (SaaS) — an organisation's effective allowances as stored on
 * its plan record (organisation_plans.effective_limits, written by
 * plan-record.ts from Base316's entitlements). Only well-formed keys are
 * read: a whole number of at least 0, or null for unlimited. Null when there
 * is nothing usable.
 */
export function readStoredAllowances(value: unknown): Partial<SaasAllowances> | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	const out: Partial<SaasAllowances> = {};
	for (const key of SAAS_ALLOWANCE_KEYS) {
		const v = raw[key];
		if (v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0)) out[key] = v as number | null;
	}
	return Object.keys(out).length ? out : null;
}

/** A tier's allowances: the stored ones where present, the tier's defaults (Draft A) elsewhere. */
export function saasAllowancesFor(tier: SaasTier, stored?: unknown, catalog: SaasCatalog = "legacy"): SaasAllowances {
	return { ...allowancesOfCatalog(catalog)[tier], ...(readStoredAllowances(stored) ?? {}) };
}

function overrideValue(value: unknown): number | null | undefined {
	if (value === null) return null;
	if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
	return undefined;
}

/**
 * The limits that apply: the catalogue, the monitored people paid for, then
 * any contract overrides. `seats` in is the subscription quantity (monitored
 * people); `seats` out is the dashboard-member cap, which it only guards.
 */
export function limitsFor(input: {
	plan: PlanKey;
	seats?: number | null;
	overrides?: unknown;
	/** SHIELD: plans — the quantity is computers (a self-serve tier), not monitored people. */
	perComputer?: boolean;
	/** SHIELD: plans (SaaS) — the live base tier; its allowances replace the plan's. */
	saasTier?: SaasTier | null;
	/** SHIELD: plans (SaaS) — the effective allowances read from Base316 (readStoredAllowances). */
	storedAllowances?: unknown;
	/**
	 * SHIELD: security-first pricing — the catalog: "security" applies the
	 * security tier's allowances, and with no live tier on Personal, the
	 * security Free's.
	 */
	saasCatalog?: SaasCatalog | null;
	/** SHIELD: security-first pricing — a standalone product: its own unit is the quantity, nothing else is covered. */
	standalone?: StandaloneProduct | null;
}): PlanLimits {
	const definition = PLANS[input.plan];
	const limits: PlanLimits = { ...definition.limits };

	if (input.plan === "team") {
		const quantity =
			typeof input.seats === "number" && input.seats > 0
				? Math.trunc(input.seats)
				: definition.defaultSeats ?? limits.seats;
		// SHIELD: plans — the quantity is monitored people, so it scales
		// devices; dashboard members get the abuse guard, not the quantity.
		if (quantity) limits.seats = memberGuardFor(quantity);
		if (input.perComputer && quantity) limits.devices = quantity;
		else if (definition.devicesPerSeat && quantity) limits.devices = quantity * definition.devicesPerSeat;
	}

	// SHIELD: plans (SaaS) — the tier's allowances, as Base316 last said
	// (base plus add-ons), else the tier's defaults.
	const catalog = input.saasCatalog ?? "legacy";
	const tier = input.saasTier ?? (catalog === "security" && input.plan === "personal" ? "free" : null);
	if (tier) {
		const allowances = saasAllowancesFor(tier, input.saasTier ? input.storedAllowances : null, catalog);
		limits.devices = allowances.computers;
		limits.telemetrySpansPerMonth = allowances.telemetrySpansPerMonth;
		limits.productionApps = allowances.productionApps;
		limits.logGbPerMonth = allowances.logGbPerMonth;
		limits.retentionDays = allowances.retentionDays;
		limits.uptimeMonitors = allowances.uptimeMonitors;
		limits.platformAiTokensPerMonth = allowances.platformAiTokensPerMonth;
		limits.protectionEventsPerMonth = allowances.protectionEventsPerMonth;
		limits.botCheckSites = allowances.botCheckSites;
		limits.botCheckVerificationsPerMonth = allowances.botCheckVerificationsPerMonth;
		// SHIELD: four-pillar billing.
		limits.metricSamplesPerMonth = allowances.metricSamplesPerMonth;
		// SHIELD: security-first pricing.
		limits.hosts = allowances.hosts;
		limits.mailboxes = allowances.mailboxes;
		limits.edgeInstances = allowances.edgeInstances;
		limits.aiAgents = allowances.aiAgents;
	}

	// SHIELD: security-first pricing — a standalone product covers its own unit
	// (the subscription quantity) and nothing else of the Security core.
	if (input.standalone) {
		const own = STANDALONE_PRODUCTS[input.standalone].covered;
		const quantity = typeof input.seats === "number" && input.seats > 0 ? Math.trunc(input.seats) : 1;
		for (const type of COVERED_TYPE_ORDER) limits[COVERED_TYPES[type].limit] = type === own ? quantity : 0;
		// Edge protects apps by its routes: they are what Edge Firewall bought.
		if (input.standalone === "edge_firewall") limits.productionApps = null;
		limits.seats = memberGuardFor(quantity);
	}

	if (input.overrides && typeof input.overrides === "object") {
		const overrides = input.overrides as Record<string, unknown>;
		for (const key of LIMIT_KEYS) {
			const value = overrideValue(overrides[key]);
			if (value !== undefined) limits[key] = value;
		}
	}
	return limits;
}

// ------------------------------------------------------- hosted fair use
//
// SHIELD: hosted fair use. What the hosted service does as an organisation
// nears its telemetry allowance (telemetrySpansPerMonth). Nothing is dropped
// silently: administrators are alerted at warnAtPercent and at 100%, and only
// above hardCeilingPercent does ingest answer 429 with Retry-After, which
// OTLP exporters honour by holding the batch and retrying.

// SHIELD: Shield360 Bot Check — the same shape for siteverify calls
// (botCheckVerificationsPerMonth): a site's forms keep working past the
// allowance, and only above hardCeilingPercent does siteverify answer 429.
// OWNER: tune these.
export const BOT_CHECK_FAIR_USE = {
	warnAtPercent: 90,
	hardCeilingPercent: 150,
};

// OWNER: tune these.
export const TELEMETRY_FAIR_USE = {
	/** The early warning. */
	warnAtPercent: 90,
	/** Above this share of the allowance ingest is refused. SHIELD360_TELEMETRY_CEILING_PERCENT overrides; never below 100. */
	hardCeilingPercent: 150,
	/** What Retry-After says while refused: usage is re-counted hourly. */
	retryAfterSeconds: 3_600,
};

/** The ceiling that applies: the environment's when it is a whole number of at least 100, else the default. */
export function telemetryCeilingPercent(env: Record<string, string | undefined> = process.env): number {
	const raw = env.SHIELD360_TELEMETRY_CEILING_PERCENT?.trim();
	const value = raw ? Number(raw) : NaN;
	return Number.isInteger(value) && value >= 100 ? value : TELEMETRY_FAIR_USE.hardCeilingPercent;
}

// --------------------------------------------------------- free accounts

// OWNER: idle cleanup for free (Personal) organisations.
export const IDLE_CLEANUP = {
	/** Days without activity before the owner is warned. SHIELD360_FREE_IDLE_WARN_DAYS overrides. */
	warnAfterDays: 60,
	/** Days without activity before the organisation is closed. SHIELD360_FREE_IDLE_CLOSE_DAYS overrides. */
	closeAfterDays: 75,
};

// OWNER: sign-up throttles on organisation creation (cloud only).
export const SIGNUP_LIMITS = {
	/** Organisations one client address may create per day. SHIELD360_SIGNUP_PER_IP_PER_DAY overrides. */
	perAddressPerDay: 5,
	/** Organisations one email domain may create per day. SHIELD360_SIGNUP_PER_DOMAIN_PER_DAY overrides. */
	perDomainPerDay: 20,
	/** Common personal-mail domains: limited per address instead, since thousands share them. */
	sharedDomains: ["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "gmx.com"],
	/** Personal organisations one person may own. */
	personalOrganisationsPerUser: 1,
};

// OWNER: how long a free-server database is kept after an upgrade moves its project.
export const RETIRED_DATABASE_GRACE_DAYS = 30;

export function numberFromEnv(name: string, fallback: number, env: Record<string, string | undefined> = process.env): number {
	const raw = env[name];
	if (raw === undefined || raw.trim() === "") return fallback;
	const value = Number(raw);
	return Number.isInteger(value) && value > 0 ? value : fallback;
}
