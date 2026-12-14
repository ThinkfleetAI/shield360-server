import type { ModuleId } from "@/lib/modules/catalog";
import type { ModuleGrantView } from "@/lib/modules/entitlements";

// SHIELD: usage metering — what Shield360 is sold by, and how the counts are
// measured against what was bought. Pure and client-safe: the usage job, the
// usage API, Settings → Licence and the admin banner all read it.
//
// Two meters:
//
//   users   monitored people: people whose AI use a collector, browser
//           extension or AI gateway reported in the month, one per person
//           however many devices they use (lib/usage/people.ts). People who
//           only sign in to the dashboard are not users.
//   apps    production applications: services with AI (LLM) spans in
//           production in the month (lib/usage/apps.ts).
//
// What was bought: a self-hosted licence's `users`, `apps` or `companyWide`
// terms (the whole install), or in the hosted SaaS the monitored-employee
// seats of the organisation's subscription. Absent means unlimited.
//
// Warnings, never enforcement: at 90% and at 100% admins see a banner and
// one `usage.threshold` alert per threshold per month. Up to 10% over is
// included (the buffer); beyond it the next quarterly true-up bills the
// difference from then on, never backwards. Monitoring and ingest are never
// refused because of these counts — except SHIELD: app limits (SaaS): on the
// hosted service a new production app past the plan's apps is refused at
// ingest, with no buffer (lib/base316/app-limits.ts); the warnings still apply.

export type UsageMeter = "users" | "apps";
export const USAGE_METERS: readonly UsageMeter[] = Object.freeze(["users", "apps"]);

/** A warning when usage reaches this much of what was bought, then again at 100. */
export const USAGE_WARN_PERCENT = 90;
export const USAGE_LIMIT_PERCENT = 100;
/** Usage up to this much over what was bought is included; beyond it is trued up. */
export const USAGE_BUFFER_PERCENT = 10;
export const USAGE_THRESHOLDS: readonly number[] = Object.freeze([USAGE_WARN_PERCENT, USAGE_LIMIT_PERCENT]);
/** Months of history the usage API returns before the current one. */
export const USAGE_HISTORY_MONTHS = 12;

// ------------------------------------------------------------------ months

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export const isUsageMonth = (value: unknown): value is string => typeof value === "string" && MONTH.test(value);

/** "2026-10" for any time in October 2026, UTC. */
export function monthOf(date: Date): string {
	return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The month's first instant and the next month's, UTC. */
export function monthRange(month: string): { start: Date; end: Date } {
	const match = MONTH.exec(month);
	if (!match) throw new Error(`Not a month: ${month}`);
	const year = Number(match[1]);
	const index = Number(match[2]) - 1;
	return { start: new Date(Date.UTC(year, index, 1)), end: new Date(Date.UTC(year, index + 1, 1)) };
}

/** The month `count` months before `month` (negative: after). */
export function shiftMonth(month: string, count: number): string {
	const { start } = monthRange(month);
	return monthOf(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - count, 1)));
}

// ------------------------------------------------------------ company-wide

/**
 * A company-wide licence covers everyone at the customer: its headcount, or
 * the headcount band it was priced at. The band's top is the people it covers;
 * the largest band is unlimited.
 */
export const COMPANY_WIDE_BANDS = Object.freeze({
	"1-250": 250,
	"251-1000": 1000,
	"1001-5000": 5000,
	"5001-10000": 10000,
	"10001-25000": 25000,
	"25001+": null,
} as const);

export type CompanyWideBand = keyof typeof COMPANY_WIDE_BANDS;
export type CompanyWideTerms = { headcount: number } | { band: CompanyWideBand };

export const MAX_USAGE_COUNT = 10_000_000;

const isCount = (value: unknown): value is number =>
	typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_USAGE_COUNT;

export const isCompanyWideBand = (value: unknown): value is CompanyWideBand =>
	typeof value === "string" && Object.prototype.hasOwnProperty.call(COMPANY_WIDE_BANDS, value);

/** `{ headcount }` or `{ band }`, exactly one. Null when it is neither. */
export function parseCompanyWide(value: unknown): CompanyWideTerms | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	const keys = Object.keys(raw);
	if (keys.length !== 1) return null;
	if (keys[0] === "headcount") return isCount(raw.headcount) ? { headcount: raw.headcount } : null;
	if (keys[0] === "band") return isCompanyWideBand(raw.band) ? { band: raw.band } : null;
	return null;
}

/** The people a company-wide licence covers; null: no limit. */
export function companyWideHeadcount(terms: CompanyWideTerms): number | null {
	return "headcount" in terms ? terms.headcount : COMPANY_WIDE_BANDS[terms.band];
}

// -------------------------------------------------------------- allowances

export type UsageAllowanceSource = "license" | "plan" | "none";

/** What was bought, per meter. Null: unlimited (or nothing sold by it). */
export type UsageAllowances = {
	source: UsageAllowanceSource;
	users: number | null;
	apps: number | null;
	companyWide?: CompanyWideTerms;
};

export const NO_ALLOWANCES: UsageAllowances = Object.freeze({ source: "none", users: null, apps: null }) as UsageAllowances;

/**
 * A licence's usage terms. `users` wins over `companyWide` when a licence
 * names both; a company-wide licence without `users` covers its headcount.
 */
export function licenseAllowances(license: { users?: number; apps?: number; companyWide?: CompanyWideTerms } | null | undefined): UsageAllowances {
	if (!license) return NO_ALLOWANCES;
	const users = license.users ?? (license.companyWide ? companyWideHeadcount(license.companyWide) : null);
	const apps = license.apps ?? null;
	if (users === null && apps === null && !license.companyWide) return NO_ALLOWANCES;
	return { source: "license", users, apps, ...(license.companyWide ? { companyWide: license.companyWide } : {}) };
}

/**
 * Modules sold per monitored employee (lib/modules/seats.ts counts their
 * seats on machines and browsers alike). Developer seats count developers, a
 * different unit, and are not the users meter.
 */
export const MONITORED_EMPLOYEE_MODULES: readonly ModuleId[] = Object.freeze(["finance", "security"] as ModuleId[]);

/**
 * The hosted plan's monitored employees: the most seats a subscription of a
 * monitored-employee module names. Unlimited when the organisation holds one
 * of those modules without a seat count (grandfathered, manual, licence), or
 * holds none with seats. SHIELD: plans (SaaS) — production applications are
 * the plan's `productionApps` limit (base tier plus app add-ons), passed in
 * by the server; null when the plan sells none.
 */
export function planAllowances(grants: ModuleGrantView[], productionApps: number | null = null): UsageAllowances {
	const apps = typeof productionApps === "number" && productionApps >= 0 ? productionApps : null;
	const relevant = grants.filter((grant) => MONITORED_EMPLOYEE_MODULES.includes(grant.module));
	const unlimitedUsers = relevant.some((grant) => grant.seats === null && grant.source !== "subscription");
	const seats = relevant.map((grant) => grant.seats).filter((n): n is number => typeof n === "number" && n > 0);
	const users = !unlimitedUsers && seats.length ? Math.max(...seats) : null;
	return users === null && apps === null ? NO_ALLOWANCES : { source: "plan", users, apps };
}

// ------------------------------------------------------------------ meters

/** ok: under 90% · warning: 90% to 100% · limit: at or over, within the buffer · beyond_buffer: past it. */
export type MeterLevel = "unlimited" | "ok" | "warning" | "limit" | "beyond_buffer";

export type MeterStatus = {
	used: number;
	allowed: number | null;
	/** What is included before a true-up: allowed plus the buffer. */
	ceiling: number | null;
	percent: number | null;
	level: MeterLevel;
};

/** Allowed plus 10% of it, rounded up, in whole numbers (100 * 1.1 is not 110 in floating point). */
export function bufferCeiling(allowed: number): number {
	return allowed + Math.ceil((allowed * USAGE_BUFFER_PERCENT) / 100);
}

export function meterStatus(used: number, allowed: number | null): MeterStatus {
	if (allowed === null || allowed <= 0) return { used, allowed: null, ceiling: null, percent: null, level: "unlimited" };
	const ceiling = bufferCeiling(allowed);
	const percent = Math.floor((used * 100) / allowed);
	const level: MeterLevel = used > ceiling ? "beyond_buffer" : used >= allowed ? "limit" : used * 100 >= allowed * USAGE_WARN_PERCENT ? "warning" : "ok";
	return { used, allowed, ceiling, percent, level };
}

/** The highest threshold (90 or 100) usage has reached; 0 below both or when unlimited. */
export function thresholdReached(used: number, allowed: number | null): number {
	if (allowed === null || allowed <= 0) return 0;
	let reached = 0;
	for (const threshold of USAGE_THRESHOLDS) if (used * 100 >= allowed * threshold) reached = threshold;
	return reached;
}

/**
 * The threshold to alert for now, given the highest already alerted this
 * month; null when there is nothing new. Usage that jumps past both alerts
 * once, for 100: the 90 warning would only repeat it.
 */
export function thresholdToAlert(used: number, allowed: number | null, alreadyAlerted: number): number | null {
	const reached = thresholdReached(used, allowed);
	return reached > alreadyAlerted ? reached : null;
}

// ------------------------------------------------------------------- views

export type UsagePeopleBySource = { machine: number; browser: number; gateway: number };

/** One month as the usage API returns it. */
export type UsageMonthView = {
	month: string;
	monitoredPeople: number;
	peopleBySource: UsagePeopleBySource;
	unattributedPeople: number;
	productionApps: number;
	appCalls: number;
	apps: { name: string; calls: number }[];
	/** SHIELD: application logs — bytes of log records sent in the month; null before it was measured. */
	logBytes?: number | null;
	final: boolean;
	computedAt: string;
};

/** A meter at or past 90% of what was bought, for the admin banner. */
export type UsageWarning = { meter: UsageMeter; used: number; allowed: number; level: Exclude<MeterLevel, "unlimited" | "ok"> };

export type UsageView = {
	month: string;
	/** The organisation's current month; null before the first run. */
	current: UsageMonthView | null;
	/** Earlier months, newest first, up to 12. */
	history: UsageMonthView[];
	allowances: UsageAllowances;
	/**
	 * What the allowances are measured against: the organisation's own counts,
	 * or (self-hosted licence) the whole install's.
	 */
	measured: { scope: "organisation" | "deployment"; monitoredPeople: number; productionApps: number };
	meters: Record<UsageMeter, MeterStatus>;
	warnPercent: number;
	bufferPercent: number;
};

/** The meters worth a banner: at or past 90% of what was bought. */
export function usageWarnings(meters: Record<UsageMeter, MeterStatus>): UsageWarning[] {
	const out: UsageWarning[] = [];
	for (const meter of USAGE_METERS) {
		const status = meters[meter];
		if (status.allowed === null || status.level === "ok" || status.level === "unlimited") continue;
		out.push({ meter, used: status.used, allowed: status.allowed, level: status.level });
	}
	return out;
}
